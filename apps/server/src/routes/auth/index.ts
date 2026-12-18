/**
 * Better Auth catch-all route.
 *
 * All /api/auth/* requests (sign-up, sign-in, sign-out, session, etc.)
 * are handled by the Better Auth handler. No manual route definitions needed.
 *
 * Client-side usage (via better-auth/client):
 *   authClient.signUp.email({ name, email, password })
 *   authClient.signIn.email({ email, password })
 *   authClient.signOut()
 *   authClient.getSession()
 */
import type { FastifyInstance, FastifyPluginAsync } from 'fastify'
import { fromNodeHeaders } from 'better-auth/node'
import { addressKey, allowed, giveBack, limitKeyOf, namedLimitsOn, reserve, resendAllowed, resetRequestAllowed, tooMany, verifyRequestAllowed, type Place } from '../../lib/rateLimit.js'
import { reserveSignIn, sendTooManySignIns, settleSignIn } from '../../lib/passwordChecks.js'
import { freshPassLine, knownFor, passLine, passWithout } from '../../lib/knownDevice.js'
import { confirmChangedEmail, resetBy } from '../../lib/auth.js'
import { getInstanceSettings } from '../../lib/instance.js'
import { eq } from 'drizzle-orm'
import { user } from '../../db/index.js'
import { oauthCapture, type CapturedProfile } from '../../lib/signInProviders.js'
import { clearPending, keepPending } from '../../lib/pendingSignIn.js'
import { VERIFY_LINK_SECONDS, modulePaths } from '../../lib/auth.js'
import { SIGNED_OUT_LIMITS, authCheckOf, authLimitOf, authPathOpen, deactivatedClosed } from '../../lib/authPaths.js'
import { checkCounts, checkFailure, refuseUnchecked } from '../../lib/signUpCheck.js'
import { groupInvite } from '../../lib/invites.js'
import { withAsker } from '../../lib/i18n.js'
import { config } from '../../config.js'
import { createHash } from 'node:crypto'
import { authEvents } from '../../lib/authEvents.js'
import { noticingStoreFailures } from '../../lib/stores.js'

// A provider's callback: /api/auth/callback/google, /api/auth/callback/authentik
const CALLBACK = /\/api\/auth\/(?:oauth2\/)?callback\/([^/?]+)$/
// Where OIDC callbacks came in before Better Auth 1.7 (0.9.1): a provider
// still set up with the old address is sent on to the new one, code and all.
const OLD_OIDC_CALLBACK = /^\/api\/auth\/oauth2\/callback\/([^/?]+)$/

const authRoutes: FastifyPluginAsync = async (fastify) => {
  // Expose current session at a convenient REST endpoint
  fastify.get('/me', async (request, reply) => {
    const session = await fastify.auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
      query: { disableCookieCache: true, disableRefresh: true },
    })
    if (!session?.user) {
      return reply.status(401).send({ error: request.t('Unauthorized') })
    }
    return reply.send({ user: session.user })
  })

  // Better Auth catch-all — handles all auth operations
  fastify.route({
    method: ['GET', 'POST'],
    url: '*',  // prefix already adds /api/auth
    async handler(request, reply) {
      const url = new URL(request.url, `http://${request.headers.host}`)
      const oldCallback = request.method === 'GET' ? url.pathname.match(OLD_OIDC_CALLBACK) : null
      if (oldCallback) return reply.redirect(`/api/auth/callback/${oldCallback[1]}${url.search}`)
      // Only the endpoints Slandr uses answer (0.10.0, S61; lib/authPaths.ts): any other is 404 before Better Auth runs
      if (!url.pathname.startsWith('/api/auth/') || !authPathOpen(request.method, url.pathname.slice('/api/auth'.length), modulePaths)) {
        return reply.status(404).send({ error: request.t('Not found') })
      }
      // A deactivated account changes nothing of itself here (0.10.0 F9, "W0-4, extended"; lib/authPaths.ts's
      // DEACTIVATED_CLOSED): refused before the path's limit, the sign-up check or Better Auth, so a refusal is never counted
      if (request.user?.deactivatedAt && deactivatedClosed(request.method, url.pathname.slice('/api/auth'.length))) {
        return reply.status(403).send({ error: request.t('Deactivated'), code: 'DEACTIVATED', message: request.t('This account is deactivated.') })
      }
      // The sign-up check (0.10.0, K4; lib/authPaths.ts's AUTH_CHECKS, lib/signUpCheck.ts), before the path's limit, the
      // counts, the body's schema, a password hashed, an invite claimed or anything written: a flood with no answer from
      // an address many people share uses up none of their counts
      const asks = authCheckOf(request.method, url.pathname.slice('/api/auth'.length))
      let settings: Awaited<ReturnType<typeof getInstanceSettings>> | undefined
      if (asks === 'signed-in') {
        // Your confirmation link again: signed in only (a session: a bot's or a demo account's token has no address to
        // confirm), and only to your own address. Signed out it went to any unconfirmed address typed in (W1 N2)
        if (!request.user || request.user.bot || request.user.demo) {
          return reply.status(401).send({ error: request.t('Unauthorized'), code: 'SIGN_IN_FIRST', message: request.t('Sign in to ask for your confirmation link again.') })
        }
        const email = (request.body as { email?: unknown } | undefined)?.email
        if (typeof email !== 'string' || email.trim().toLowerCase() !== request.user.email.toLowerCase()) {
          return reply.status(400).send({ error: request.t('Bad request'), code: 'NOT_YOUR_EMAIL', message: request.t('A confirmation link goes only to your own email address.') })
        }
      } else if (asks) {
        settings = await getInstanceSettings(fastify.db)
        // (first-run setup's sign-up has the setup code for its check, with its own limit: lib/auth.ts's gateSignUp)
        const setup = asks === 'sign-up' && !settings.setupCompletedAt
        // (no answer at all is an older page or app: its words say to reload or update, k4c)
        const unchecked = setup ? null : await checkFailure(request, asks, settings)
        if (unchecked) return refuseUnchecked(request, reply, unchecked)
      }
      // Each path's own limit (0.10.0, K1c; lib/authPaths.ts's AUTH_LIMITS), refused in the asker's words: signing up and
      // signing in always per address (SIGNED_OUT_LIMITS: a cookie or a token on the request doesn't move them), the rest
      // per account when signed in. Better Auth's own limiter is off: it counted every path per address, so
      // a lecture hall opening the app at once was refused its sessions, and signed-in paths shared one address's count
      // Signing up and asking for a reset (0.10.0, K4-D2): while the sign-up check is on, each one here has passed it, and
      // their per-address counts grow with API_REQUESTS_PER_ADDRESS over its 600 (a campus behind one address). A sign-up
      // through a group invite (lib/invites.ts's groupInvite, k4c, S122: ticked "for a group", with max uses, while its
      // maker is still here and holds what made it: Manage access for an instance invite, Manage server for a server's
      // while Access allows them; never an unticked invite, which any member can make: fix round 1) takes a place in its address's signUpInvite instead (500 an hour, scaled), refused
      // past it without being counted, and gives it back once it has made the account (below): the invite's uses count
      // the accounts, the address only the tries that failed, so neither a stranger's tries nor a lecture's burst or
      // typing mistakes take the invite or the address from the rest (fix round 2)
      const checked = !!settings && checkCounts(settings)
      const limit = authLimitOf(request.method, url.pathname.slice('/api/auth'.length), modulePaths)
      let givesBack: { who: string; place: Place } | null = null
      if (limit) {
        const who = request.user && !SIGNED_OUT_LIMITS.has(limit) ? limitKeyOf(request.user) : `ip:${addressKey(request.ip)}`
        if (limit === 'signUp' && settings && (await groupInvite(fastify.db, (request.body as { inviteCode?: unknown } | undefined)?.inviteCode, settings))) {
          const place = await reserve(fastify, 'signUpInvite', who, checked)
          if (!place) return tooMany(fastify, reply, 'signUpInvite', who)
          givesBack = { who, place }
        } else if (!(await allowed(fastify, limit, who, checked))) return tooMany(fastify, reply, limit, who)
      }
      // Signing in with a password (0.10.0, K1c): wrong ones counted for the email, from this address and from all of
      // them, before anything is hashed (lib/passwordChecks.ts); refused past either with nothing hashed
      const signIn = namedLimitsOn && request.method === 'POST' && url.pathname === '/api/auth/sign-in/email' ? (request.body as { email?: unknown } | undefined)?.email : undefined
      const counting = typeof signIn === 'string' && signIn.trim() ? { email: signIn, address: addressKey(request.ip) } : null
      // Whose email it is, and whether this browser has signed in to that account before (lib/knownDevice.ts): a pass
      // for another account counts for nothing; a deactivated account's counts (its owner signing in to come back:
      // deactivating forgot every pass it had, so one it holds was given since, for its right password or a completed
      // reset). Emails are kept lower-cased
      // (Better Auth's internal adapter lower-cases them on every write and finds the account at sign-in the same way),
      // so this reads user_email_unique rather than every account (fix round 2)
      const owner = counting ? (await fastify.db.select({ id: user.id }).from(user)
        .where(eq(user.email, counting.email.trim().toLowerCase())).limit(1))[0] : undefined
      if (counting) {
        // (read each sign-in: Instance admin → Sign-in can turn the email-wide count off, and that holds at once)
        const settings = await getInstanceSettings(fastify.db)
        const notHeldByEmail = !settings.passwordCountPerEmail || (!!owner && (await knownFor(request.headers.cookie, owner.id)))
        const refused = await reserveSignIn(counting.email, counting.address, notHeldByEmail)
        if (refused) return sendTooManySignIns(request, reply, refused, settings.emailEnabled)
      }
      // Asking for a reset email: a few an hour per address and per IP.
      // Past that, the usual reply without sending anything, so it still
      // says nothing about whether the address has an account.
      if (request.method === 'POST' && url.pathname.endsWith('/request-password-reset')) {
        const email = (request.body as { email?: unknown } | undefined)?.email
        if (typeof email === 'string' && !(await resetRequestAllowed(fastify, request.ip, email, checked))) {
          return reply.send({ status: true, message: request.t('If this email exists in our system, check your email for the reset link') })
        }
      }
      // Your confirmation link again: 3 an hour for your account, and no count for the address (0.10.0, K4-D2: signed in
      // only, above). A new email's link: 3 an hour for that address and 10 from one address, as before
      const fewLinks = () => reply.status(429).send({ message: request.t("That's a few links already. Check your inbox and spam folder, or try again in an hour.") })
      if (asks === 'signed-in' && request.user && !(await resendAllowed(fastify, request.user.id))) return fewLinks()
      if (request.method === 'POST' && url.pathname.endsWith('/change-email')) {
        const newEmail = (request.body as { newEmail?: unknown } | undefined)?.newEmail
        if (typeof newEmail === 'string' && !(await verifyRequestAllowed(fastify, request.ip, newEmail))) return fewLinks()
      }
      // A confirmation link works once (6.4): one already used goes to
      // /verified with an error rather than confirming (or changing) again.
      const verifyToken = request.method === 'GET' && url.pathname.endsWith('/verify-email') ? url.searchParams.get('token') : null
      const usedKey = verifyToken ? `used:verify:${createHash('sha256').update(verifyToken).digest('base64url')}` : null
      // A link opened without the page it came back to (its callbackURL taken off, or empty) comes back to /verified
      // as the mailed one does, rather than Better Auth's JSON (0.10.0 K6 fix round 1); either answer counts below
      if (verifyToken && !url.searchParams.get('callbackURL')) url.searchParams.set('callbackURL', `${config.CLIENT_URL}/verified`)
      if (usedKey && (await fastify.redis.exists(usedKey))) {
        return reply.redirect(`${config.CLIENT_URL}/verified?error=LINK_USED`)
      }
      // …and a new email's link, mailed before its account was deactivated, changes nothing (0.10.0 F9): the token names
      // the address it replaces (Better Auth checks its signature after this; a forged one is refused there anyway)
      if (verifyToken && (await changesDeactivatedEmail(fastify, verifyToken))) {
        return reply.redirect(`${config.CLIENT_URL}/verified?error=DEACTIVATED`)
      }
      const headers = new Headers()
      Object.entries(request.headers).forEach(([key, value]) => {
        if (value) headers.append(key, Array.isArray(value) ? value.join(', ') : value)
      })
      const req = new Request(url.toString(), {
        method: request.method,
        headers,
        body:
          request.method !== 'GET' && request.body
            ? JSON.stringify(request.body)
            : undefined,
      })
      // Coming back from a provider: note who it was, in case the sign-in
      // can't finish here (1.8, 1.9) and a page has to ask what next.
      const callback = request.method === 'GET' ? CALLBACK.exec(url.pathname) : null
      const seen: { profile?: CapturedProfile; inviteCode?: string | null } = {}
      // (in the asker's words: Better Auth's hooks say Slandr's refusals with lib/i18n.ts's askerT)
      let response: Response
      // (a store that didn't answer, which Better Auth answers with a 500 of its own: thrown as itself, so the answer is
      // 503 STORE_UNAVAILABLE, 0.10.0 F7: lib/stores.ts)
      const box: { err?: unknown } = {}
      try {
        response = await noticingStoreFailures(box, () => withAsker(request, () => (callback ? oauthCapture.run(seen, () => fastify.auth.handler(req)) : fastify.auth.handler(req))))
        if (response.status >= 500 && box.err) throw box.err
      } catch (err) {
        // (a sign-in that failed on its way gave no answer about the password: its reservation goes back)
        if (counting) await settleSignIn(counting.email, counting.address, false)
        throw box.err ?? err
      }
      // A link that worked: Better Auth's redirect with no error, or its 200 when there's no page to go back to
      const linkWorked = (response.status === 302 && !new URL(response.headers.get('location') ?? '', url).searchParams.has('error')) || response.status === 200
      if (usedKey && verifyToken && linkWorked) {
        await fastify.redis.set(usedKey, '1', 'EX', VERIFY_LINK_SECONDS + 60)
        // (a new address's link: confirmed, and the old address told, whatever the account was before: lib/auth.ts)
        await confirmChangedEmail(verifyToken)
      }
      const body = await response.text()
      // (a sign-up through a group invite that made its account: its count back; a failed one, or one whose handler
      // threw, keeps it; and one whose window ended meanwhile gives nothing to the next: lib/rateLimit.ts's giveBack)
      if (givesBack && response.status === 200) await giveBack(fastify, 'signUpInvite', givesBack.who, givesBack.place)
      if (counting) {
        // A wrong password, or no such account, is Better Auth's 401 INVALID_EMAIL_OR_PASSWORD; anything else (signed
        // in, the 2FA step, an email to confirm first) gives the reservation back
        let code: string | undefined
        try { code = (JSON.parse(body) as { code?: string }).code } catch { /* not JSON */ }
        await settleSignIn(counting.email, counting.address, response.status === 401 && code === 'INVALID_EMAIL_OR_PASSWORD')
      }
      // The device pass (lib/knownDevice.ts), only where the right password was typed (fix round 3)
      if (request.method === 'POST' && response.ok) {
        const given = request.startedAt || Date.now()
        // (the answer's session: its token and whose it is; nothing on the 2FA step's answer, which has no session)
        type Made = { token?: unknown; user?: { id?: unknown } | null; twoFactorRedirect?: unknown } | null
        const made = ((): Made => { try { return JSON.parse(body) as Made } catch { return null } })()
        const sessionFor = made && typeof made.token === 'string' && made.token && typeof made.user?.id === 'string' && !made.twoFactorRedirect ? made.user.id : null
        if (url.pathname === '/api/auth/sign-in/email' && owner) {
          if (sessionFor === owner.id) {
            // The right password, and a whole session for its account (no 2FA, or a device trusted to skip the code)
            const line = passLine(request.headers.cookie, owner.id, given)
            if (line) reply.header('set-cookie', line)
          } else if (made?.twoFactorRedirect) {
            // The right password, the code still to come: Better Auth's two_factor cookie names this sign-in, and the
            // right code with it gives the pass (no other way into the 2FA step carries it: a passkey or a provider)
            const step = response.headers.getSetCookie().map((c) => /^[^=;]*two_factor=([^;]+)/.exec(c)?.[1]).find(Boolean)
            if (step) await fastify.redis.set(`pass:2fa:${createHash('sha256').update(step).digest('base64url')}`, owner.id, 'EX', 600)
          }
        } else if ((url.pathname === '/api/auth/two-factor/verify-totp' || url.pathname === '/api/auth/two-factor/verify-backup-code') && sessionFor) {
          const step = /(?:^|;\s*)[^=;]*two_factor=([^;]+)/.exec([request.headers.cookie ?? ''].flat().join('; '))?.[1]
          const began = step ? await fastify.redis.getdel(`pass:2fa:${createHash('sha256').update(step).digest('base64url')}`) : null
          if (began === sessionFor) {
            const line = passLine(request.headers.cookie, sessionFor, given)
            if (line) reply.header('set-cookie', line)
          }
        } else if (url.pathname === '/api/auth/reset-password') {
          // A completed reset (the emailed or Admin's link its proof), its pass given just past the revocation it made
          const reset = resetBy.get(req)
          const line = reset ? await freshPassLine(request.headers.cookie, reset) : null
          if (line) reply.header('set-cookie', line)
        } else if (url.pathname === '/api/auth/sign-up/email' && sessionFor) {
          // A sign-up that made a session for its new account (none where an email must be confirmed first): its
          // password was just typed
          const line = await freshPassLine(request.headers.cookie, sessionFor)
          if (line) reply.header('set-cookie', line)
        } else if (url.pathname === '/api/auth/change-password' && request.user && !request.user.bot && !request.user.demo) {
          // A new password, the current one checked: this browser's pass given again, just past the change it made
          // (other browsers' passes stay ended)
          const line = await freshPassLine(request.headers.cookie, request.user.id)
          if (line) reply.header('set-cookie', line)
        }
      }
      // Signing out takes this account's entry out of the browser's pass (a shared or lab computer)
      if (request.method === 'POST' && url.pathname === '/api/auth/sign-out' && request.user) {
        const line = passWithout(request.headers.cookie, request.user.id)
        if (line) reply.header('set-cookie', line)
        // …and closes that session's open connections, on every node (0.10.0 F9a, S112: they stayed open, hearing their
        // rooms, until they next sent something). Better Auth's after-hook has no session by then (lib/auth.ts's
        // announceAccountChanges), so it's told here, by the session's own room: nothing is looked up per connection, so
        // a lab of 200 signing out at once costs the instance nothing more; the account's other sessions keep theirs
        if (response.ok && request.sessionId && !request.user.bot && !request.user.demo) authEvents.emit('sessionEnded', { sessionId: request.sessionId })
      }
      if (callback) {
        // A refusal from Slandr's own sign-up rules (gateProviderSignUp:
        // invite_only, invite_used_up…) comes back from Better Auth 1.7 as an
        // error reply, where its own refusals (signup_disabled) redirect. A
        // browser is in the middle of a sign-in, so send it on to the page
        // that explains, with the code, as those do.
        if (response.status >= 400) {
          let code = 'provider_error'
          try {
            const said = JSON.parse(body) as { message?: string; code?: string }
            // An account being deleted with everything it posted (0.9.21): its own word, so the page says it in full
            code = said.code === 'ERASING' ? 'erasing' : said.message || code
          } catch { /* not JSON */ }
          // The rules and terms not ticked (0.9.21), or (1.0.0) changed while the page showed them: the way back is the
          // invite's page, where the box is
          const invite = ['rules_not_accepted', 'about_changed', 'privacy_changed'].includes(code) && seen.inviteCode && /^[A-Za-z0-9_-]{1,64}$/.test(seen.inviteCode) ? `&invite=${seen.inviteCode}` : ''
          return reply.redirect(`${config.CLIENT_URL}/sign-in/provider?error=${encodeURIComponent(code)}${invite}`)
        }
        const location = response.headers.get('location') ?? ''
        const error = new URL(location, url).searchParams.get('error')
        if (error === 'signup_disabled' || error === 'account_not_linked') {
          await keepPending(fastify, request, reply, { providerId: callback[1], reason: error === 'signup_disabled' ? 'new' : 'exists', profile: seen.profile, inviteCode: seen.inviteCode ?? null })
        } else if (!error && response.status === 302) {
          await clearPending(fastify, request, reply)
        }
      }
      reply.status(response.status)
      response.headers.forEach((value, key) => reply.header(key, value))
      return reply.send(body || null)
    },
  })
}

export default authRoutes

/** Whether an email link is a change of address (its token's updateTo) for an account that is deactivated now. */
async function changesDeactivatedEmail(fastify: FastifyInstance, token: string): Promise<boolean> {
  let payload: { email?: unknown; updateTo?: unknown }
  try { payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as typeof payload } catch { return false }
  if (typeof payload.updateTo !== 'string' || typeof payload.email !== 'string') return false
  const [row] = await fastify.db.select({ at: user.deactivatedAt }).from(user).where(eq(user.email, payload.email.trim().toLowerCase())).limit(1)
  return !!row?.at
}
