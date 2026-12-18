// Signing in with other accounts (0.6.0, 1.6–1.10, 5.13–5.15, 6.9–6.10),
// against a small OpenID Connect provider this suite runs itself. A saved
// client secret stays with the issuer it was saved for (0.9.13): another
// issuer's address needs the secret entered again. Changing the mail server
// asks you to prove it's you (0.9.13): an account with no password signs in
// again through its provider, and a provider's sign-in never stands in for
// the password of an account that has one. A connection belongs to the issuer
// it was made through (0.9.18): another issuer under the same name drops it.
// Saving a provider
// restarts the server, so this needs one that comes back by itself (a
// loop, or Docker); `pnpm dev:server` (tsx watch) doesn't.
import {
  check, finish, http, jar, signUp, signIn, deleteAccount, cleanupLeftovers, query, setRank, fixtureInvite, deleteInvite,
  sleep, startMockOidc, T, BASE, ORIGIN, PASSWORD, MAILPIT_SMTP, takeOverEmail, restoreEmail, notConfirmed, freshMarks, envVar,
} from './helpers.mjs'

const P = 'it-prov'
await cleanupLeftovers(P)

// ------------------------------------------------------------ the provider
const provider = await startMockOidc()
const { issuer: ISSUER, mock } = provider
// With an end-session page (0.9.19): signing out hands it the ID token as its hint
mock.endSession = true

// Going through the provider as a browser would: start, the provider's
// page (which says yes at once), then back to Slandr's callback.
async function through(j, who, { path = '/api/auth/sign-in/social', body = {} } = {}) {
  mock.who = who
  const start = j.take(await http(j.header, 'POST', path, {
    provider: 'mockid', callbackURL: `${ORIGIN}/`, errorCallbackURL: `${ORIGIN}/sign-in/provider`, ...body,
  }))
  if (start.status !== 200) return { status: start.status, json: start.json }
  const page = await fetch(start.json.url, { redirect: 'manual' })
  const back = await fetch(page.headers.get('location'), { redirect: 'manual', headers: { Cookie: j.header } })
  const setCookie = back.headers.getSetCookie()
  j.take({ setCookie })
  const location = back.headers.get('location') ?? ''
  return { status: back.status, location, error: location ? new URL(location).searchParams.get('error') : null, setCookie }
}

// After a save the server restarts; wait until it's back with (or without) the provider. Up to 90 s: under Docker's
// --restart (CI, production) each restart within 10 s of the last start waits twice as long as the one before, from
// 100 ms up to a minute, and this suite restarts it a dozen times in quick succession (its tenth waited 53 s on CI).
async function restarted(want) {
  const until = Date.now() + 90_000
  await sleep(1500)
  while (Date.now() < until) {
    try {
      const res = await fetch(`${BASE}/api/instance`)
      if (res.ok) {
        const ids = (await res.json()).instance.signInProviders.map((p) => p.id)
        if (ids.includes('mockid') === want) return true
      }
    } catch { /* restarting */ }
    await sleep(500)
  }
  return false
}

const [settings] = await query(`select open_registration from instance_settings where id = 1`)
await query(`update instance_settings set open_registration = false where id = 1`)
const users = []
const rinEmail = `${P}-rin-${T}@test.local`
let server, invite, elsewhere, emailSaved, madeGoogle = false
// About <instance> (0.7.2), written for the sign-up below, then put back.
const [aboutBefore] = await query(`select about from instance_settings where id = 1`)
try {
  // Leftovers from an interrupted run.
  await query(`delete from account where provider_id = 'mockid'`)
  const stale = await query(`select 1 from sign_in_providers where id = 'mockid'`)

  const admin = await signUp(P, 'admin', 'Prov Admin'), me = await signUp(P, 'me', 'Prov Me'), other = await signUp(P, 'other', 'Prov Other')
  users.push(admin, me, other)
  await setRank(admin.id, 'admin')
  admin.cookie = (await signIn(admin.email)).cookie
  if (stale.length) {
    await http(admin.cookie, 'DELETE', '/api/instance/sign-in/mockid')
    await restarted(false)
    admin.cookie = (await signIn(admin.email)).cookie
  }

  // ------------------------------------------------------------ Instance admin → Sign-in
  let page = await http(admin.cookie, 'GET', '/api/instance/sign-in')
  check('the Sign-in page lists Google, Discord and GitHub, set up or not', [200, ['google', 'discord', 'github']],
    [page.status, page.json.providers.slice(0, 3).map((p) => p.id)])
  // The API's own address (BETTER_AUTH_URL), which the runner's API_URL is
  check('with the address to paste at each', `${BASE}/api/auth/callback/google`, page.json.providers[0].redirectUrl)
  check('only for those who manage access', 403, (await http(me.cookie, 'GET', '/api/instance/sign-in')).status)

  const oidc = { kind: 'oidc', name: 'Mockid', issuer: ISSUER, clientId: 'slandr', clientSecret: 's3cret' }
  const unreachable = await http(admin.cookie, 'POST', '/api/instance/sign-in', { ...oidc, issuer: 'http://localhost:4456' })
  check('an issuer that doesn’t answer is refused, nothing saved', [422, 0],
    [unreachable.status, (await query(`select 1 from sign_in_providers where id = 'mockid'`)).length])
  // On the open internet only (0.10.0, S103), unless whoever runs the machine names the issuer in OIDC_PRIVATE_ISSUERS
  // (localhost and 127.0.0.1 here, for the mock): otherwise saving one would tell an Admin what any service on the
  // machine's network answers. Each stand-in counts what reached it; a refused one is reached by nothing.
  {
    const { createServer } = await import('node:http')
    const standIn = async (host, port, answer) => {
      const s = { hits: 0 }
      s.server = createServer((req, res) => { s.hits++; answer(req, res) })
      await new Promise((r) => s.server.listen(port, host, r))
      return s
    }
    const doc = (issuer, over = {}) => (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, ...over }))
    }
    const words = (host) => `${host} is on a private network. To use a sign-in provider on your own network, add its name to OIDC_PRIVATE_ISSUERS in deploy/.env.`
    // Another loopback address, not named: a service on this machine an Admin shouldn't reach
    const unlisted = await standIn('127.0.0.2', 4459, doc('http://127.0.0.2:4459'))
    // A named one (127.0.0.1) whose settings send the server to the network's router; one that redirects into the network
    const routerDoc = await standIn('127.0.0.1', 4460, doc('http://127.0.0.1:4460', { token_endpoint: 'http://192.168.1.1/token' }))
    const redirects = await standIn('127.0.0.1', 4461, (req, res) => { res.writeHead(302, { location: 'http://10.0.0.1/.well-known/openid-configuration' }); res.end() })
    try {
      for (const [issuer, host, reached] of [['http://127.0.0.2:4459', '127.0.0.2', unlisted], ['http://169.254.169.254', '169.254.169.254', null], ['http://127.0.0.1:4460', '192.168.1.1', null],
        ['http://127.0.0.1:4461', '10.0.0.1', null]]) {
        const r = await http(admin.cookie, 'POST', '/api/instance/sign-in', { ...oidc, issuer })
        check(`an issuer at ${issuer} is refused as on a private network (${host}), nothing saved${reached ? ', nothing sent to it' : ''}`, [422, words(host), 0, 0],
          [r.status, r.json?.message, (await query(`select 1 from sign_in_providers where id = 'mockid'`)).length, reached?.hits ?? 0])
        // (Saved after all: the server restarts with it; take it out again, so each issuer here is tried on its own)
        if (r.status === 202) {
          await restarted(true)
          admin.cookie = (await signIn(admin.email)).cookie
          await http(admin.cookie, 'DELETE', '/api/instance/sign-in/mockid')
          await restarted(false)
          admin.cookie = (await signIn(admin.email)).cookie
        }
      }
      check('…the named one was asked for its settings, once', 1, routerDoc.hits)
      check('…the one that redirects was asked once, and its redirect not followed', 1, redirects.hits)
    } finally {
      for (const s of [unlisted, routerDoc, redirects]) s.server.close()
    }
  }
  const noSecret = await http(admin.cookie, 'POST', '/api/instance/sign-in', { ...oidc, clientSecret: '' })
  check('a new provider needs its secret', 400, noSecret.status)
  const noKind = await http(admin.cookie, 'PUT', '/api/instance/sign-in/google', { kind: 'github', clientId: 'x', clientSecret: 'y' })
  check('Google stays Google', 400, noKind.status)

  const saved = await http(admin.cookie, 'POST', '/api/instance/sign-in', oidc)
  if (saved.json?.message?.includes('OIDC_PRIVATE_ISSUERS')) console.log('  (the mock provider is on this machine: start the server with OIDC_PRIVATE_ISSUERS=localhost,127.0.0.1)')
  check('saving checks the issuer, then restarts', [202, true, 'mockid'], [saved.status, saved.json.restarting, saved.json.id])
  const [stored] = await query(`select client_secret from sign_in_providers where id = 'mockid'`)
  check('the secret is stored encrypted', false, stored.client_secret.includes('s3cret'))
  check('the server came back with it', true, await restarted(true))
  const info = await (await fetch(`${BASE}/api/instance`)).json()
  check('the sign-in page offers it', [{ id: 'mockid', kind: 'oidc', name: 'Mockid' }], info.instance.signInProviders)
  check('Sign-in never sends the secret back', false, JSON.stringify((await http(admin.cookie, 'GET', '/api/instance/sign-in')).json).includes('s3cret'))

  // ------------------------------------------------------------ nobody here yet (1.8)
  const rin = { sub: `rin-${T}`, email: rinEmail, email_verified: true, name: 'Rin H', preferred_username: 'rin-h', picture: 'https://tracker.example/pixel.png' }
  const browser = jar()
  const bad = await http(null, 'POST', '/api/auth/sign-in/social', { provider: 'mockid', callbackURL: `${ORIGIN}/`, additionalData: { role: 'creator' } })
  check('only an invite code, a name, accepting the rules and the page that led here can come along', 400, bad.status)
  const newcomer = await through(browser, rin)
  check('a stranger isn’t signed up without asking', ['signup_disabled', false], [newcomer.error, browser.has('session_token')])
  // Its cookie (0.10.0 K6): on https __Host-slandr_pending at Path=/ (so a site under the same parent domain can't set
  // one for this one to read), Secure; on http slandr_pending at /api, as before. HttpOnly and Lax either way, no Domain.
  const https = envVar('BETTER_AUTH_URL')?.startsWith('https://') === true
  const waiting = newcomer.setCookie.find((c) => /^(__Host-)?slandr_pending=/.test(c)) ?? ''
  check(`the sign-in waits behind ${https ? '__Host-slandr_pending at Path=/, Secure' : 'slandr_pending at Path=/api'}, HttpOnly, SameSite=Lax, no Domain`,
    [https ? '__Host-slandr_pending' : 'slandr_pending', https ? '/' : '/api', https, true, true, false],
    [waiting.split('=')[0], waiting.match(/;\s*Path=([^;]*)/i)?.[1], /;\s*Secure/i.test(waiting), /;\s*HttpOnly/i.test(waiting), /;\s*SameSite=Lax/i.test(waiting), /;\s*Domain=/i.test(waiting)])
  const pending = await http(browser.header, 'GET', '/api/sign-in/pending')
  check('the next page knows who came back', [200, 'new', 'rin-h', 'Rin H', rinEmail, true, 'Mockid'],
    [pending.status, pending.json.pending.reason, pending.json.pending.login, pending.json.pending.name, pending.json.pending.email, pending.json.pending.emailVerified, pending.json.pending.provider.name])
  check('nobody else does', 404, (await http(null, 'GET', '/api/sign-in/pending')).status)

  const closed = await through(browser, rin, { body: { requestSignUp: true } })
  check('asking to sign up still needs an invite while it’s invite-only', ['invite_only', 0],
    [closed.error, (await query(`select 1 from "user" where email = $1`, [rinEmail])).length])
  // An ID token sent straight to /sign-in/social (0.9.21): it made an account with no sign-in state, past the rules. A real
  // one from the provider (signed, for this client), as a stranger's own browser could get it.
  mock.who = { sub: `tok-${T}`, email: `${P}-tok-${T}@test.local`, email_verified: true, name: 'Tok Stranger' }
  const code = new URL((await fetch(`${ISSUER}/authorize?client_id=slandr&redirect_uri=${encodeURIComponent(`${ORIGIN}/`)}&state=x`, { redirect: 'manual' })).headers.get('location')).searchParams.get('code')
  const minted = (await (await fetch(`${ISSUER}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${code}` })).json()).id_token
  const byToken = await http(null, 'POST', '/api/auth/sign-in/social', { provider: 'mockid', idToken: { token: minted }, requestSignUp: true, callbackURL: `${ORIGIN}/` })
  check('an ID token sent to /sign-in/social is refused (0.9.21): no account, no session', [400, 0, false],
    [byToken.status, (await query(`select 1 from "user" where email = $1`, [mock.who.email])).length, byToken.setCookie.some((c) => c.includes('session_token'))])

  server = (await http(admin.cookie, 'POST', '/api/servers', { name: `Prov ${T}` })).json.server
  invite = await fixtureInvite({ serverId: server.id })
  await query(`update instance_settings set about = '## Rules' where id = 1`)
  // The rules and terms (0.9.21): written, a provider sign-up with an invite and no tick is refused as an email one is,
  // nothing made and the invite not used
  const unticked = await through(browser, rin, { body: { requestSignUp: true, additionalData: { inviteCode: invite.code, name: 'Rin Chosen', from: 'front' } } })
  const ticked0 = await through(browser, rin, { body: { requestSignUp: true, additionalData: { inviteCode: invite.code, name: 'Rin Chosen', acceptAbout: false } } })
  check('with the front page written, a provider sign-up without accepting it is refused (rules_not_accepted, the invite named for the way back), with acceptAbout left out or false', [302, `${ORIGIN}/sign-in/provider?error=rules_not_accepted&invite=${invite.code}`, `${ORIGIN}/sign-in/provider?error=rules_not_accepted&invite=${invite.code}`, false],
    [unticked.status, unticked.location, ticked0.location, browser.has('session_token')])
  check('…no account made, and the invite not used', [0, 0],
    [(await query(`select 1 from "user" where email = $1`, [rinEmail])).length, (await query(`select use_count from invites where id = $1`, [invite.id]))[0]?.use_count])
  const joined = await through(browser, rin, { body: { requestSignUp: true, additionalData: { inviteCode: invite.code, name: 'Rin Chosen', acceptAbout: true, from: 'front' } } })
  check('with an invite, the account is made and signed in', [302, null, `${ORIGIN}/`, true], [joined.status, joined.error, joined.location, browser.has('session_token')])
  const [made] = await query(`select id, name, image, email_verified from "user" where email = $1`, [rinEmail])
  users.push({ id: made?.id, email: rinEmail, cookie: browser.header })
  check('with the chosen name, no picture from the provider, email confirmed by it', ['Rin Chosen', null, true], [made?.name, made?.image, made?.email_verified])
  check('accepting About on the "New here?" page counts, with when (0.9.19)', [[0, true]],
    (await query(`select about_accepted_version v, about_accepted_at t from "user" where id = $1`, [made.id])).map((r) => [r.v, Math.abs(Date.now() - (r.t?.getTime() ?? 0)) < 60_000]))
  await query(`update instance_settings set about = $1 where id = 1`, [aboutBefore.about])
  check('the server invite joined its server', 1, (await query(`select 1 from server_members where user_id = $1 and server_id = $2`, [made.id, server.id])).length)
  // The public page that led here (0.9.19) rides with the sign-in's state, as the invite does: told to a module listening
  // for account.created (the test module, where it's loaded)
  const toldHere = await http(null, 'GET', '/api/plugins/test-plugin/told')
  if (toldHere.status === 200) {
    await sleep(300)
    const created = (await http(null, 'GET', '/api/plugins/test-plugin/told')).json.told.filter((e) => e.name === 'account.created' && e.payload.userId === made.id)
    check('…and account.created says the front page led to it, by a provider', [['provider', 'front']], created.map((e) => [e.payload.via, e.payload.from]))
  }
  check('the invite was used once', 1, (await query(`select use_count from invites where id = $1`, [invite.id]))[0].use_count)
  check('the waiting sign-in is cleared', 404, (await http(browser.header, 'GET', '/api/sign-in/pending')).status)

  let sec = await http(browser.header, 'GET', '/api/users/me/sign-in')
  check('Security: no password, Mockid connected', [false, true], [sec.json.hasPassword, !!sec.json.providers.find((p) => p.id === 'mockid').connected])
  page = await http(admin.cookie, 'GET', '/api/instance/sign-in')
  const row = () => page.json.providers.find((p) => p.id === 'mockid')
  check('the Sign-in page counts who connected it, and who has no other way in', [1, 1], [row().connected, row().onlyWay])

  // ------------------------------------------------------------ the mail server, with no password (0.9.13)
  // An instance with no mail server yet, so a save by anyone but the Creator is kept as a proposal (202).
  emailSaved = await takeOverEmail()
  await query(`update instance_settings set smtp_host = null, smtp_port = null, smtp_encryption = null, smtp_username = null, smtp_password = null,
    smtp_from = null, email_enabled = false where id = 1`)
  // An Admin needs a password (0.9.13): with none, Instance admin is closed to them until they set one, and the first
  // one needs a fresh sign-in through their provider; then Confirm it's you asks for it, as for anyone with a password.
  await setRank(made.id, 'admin')
  await notConfirmed({ id: made.id })
  const mailServer = { ...MAILPIT_SMTP, from: `Slandr Test <no-reply-${T}@test.local>` }
  const unproved = await http(browser.header, 'PUT', '/api/instance/email', mailServer)
  check('an Admin with no password is refused the mail server: a password comes first', [403, 'PASSWORD_FIRST'], [unproved.status, unproved.json?.code])
  const signedInAgain = jar()
  await through(signedInAgain, rin)
  const stillNot = await http(signedInAgain.header, 'PUT', '/api/instance/email', mailServer)
  check('…signing in again through the provider does not open it', [403, 'PASSWORD_FIRST'], [stillNot.status, stillNot.json?.code])
  const borrowed = await http(browser.header, 'POST', '/api/users/me/password', { newPassword: PASSWORD })
  check('…and their first password needs that fresh sign-in: a session without it is refused', [403, 'SIGN_IN_AGAIN'], [borrowed.status, borrowed.json?.code])
  check('…with it, the password is set', 204, (await http(signedInAgain.header, 'POST', '/api/users/me/password', { newPassword: PASSWORD })).status)
  const providerOnly = await http(signedInAgain.header, 'PUT', '/api/instance/email', mailServer)
  check('…then a provider sign-in no longer stands in: Confirm it’s you asks for the password', [403, 'CONFIRM_FIRST', true], [providerOnly.status, providerOnly.json?.code, providerOnly.json?.hasPassword])
  check('(confirmed with it)', 204, (await http(signedInAgain.header, 'POST', '/api/users/me/reauth', { password: PASSWORD })).status)
  const proved = await http(signedInAgain.header, 'PUT', '/api/instance/email', mailServer)
  check('…and the change goes through, as a proposal', [202, 'localhost'], [proved.status, proved.json?.proposal?.host])
  await http(signedInAgain.header, 'DELETE', '/api/instance/email/proposal')
  await restoreEmail(emailSaved)
  emailSaved = null
  await setRank(made.id, 'user')
  // Back to no password, for the checks below that set the first one
  await query(`delete from account where user_id = $1 and provider_id = 'credential'`, [made.id])

  // An account with no password connects a provider, or adds a passkey, only within 5 minutes of signing in through its
  // own (0.9.13): otherwise a borrowed session could add a way in of the borrower's and sign in through it.
  await notConfirmed({ id: made.id })
  const otherProvider = await http(browser.header, 'POST', '/api/auth/link-social', { provider: 'google', callbackURL: `${ORIGIN}/settings/security` })
  check('an account with no password connects a provider only after a fresh sign-in through its own', [403, 'SIGN_IN_AGAIN'], [otherProvider.status, otherProvider.json?.code])
  const sameProvider = await http(browser.header, 'POST', '/api/auth/link-social', { provider: 'mockid', callbackURL: `${ORIGIN}/settings/security` })
  check('…a second account of the provider it already has, too', [403, 'SIGN_IN_AGAIN'], [sameProvider.status, sameProvider.json?.code])
  const passkeyLate = await http(browser.header, 'GET', '/api/auth/passkey/generate-register-options')
  check('…and adds a passkey only then', [403, 'SIGN_IN_AGAIN'], [passkeyLate.status, passkeyLate.json?.code])
  const freshAgain = jar()
  await through(freshAgain, rin)
  const passkeyFresh = await http(freshAgain.header, 'GET', '/api/auth/passkey/generate-register-options')
  check('…which a fresh sign-in through it opens', [200, true], [passkeyFresh.status, !!passkeyFresh.json?.challenge])

  const unlink = await http(browser.header, 'POST', '/api/auth/unlink-account', { providerId: 'mockid' })
  check('you can’t remove your last way to sign in', 400, unlink.status)
  // Every account's first password needs a fresh sign-in through its provider (0.9.18), not only an Admin's: a
  // borrowed session could give it one and then Confirm it's you with it
  const lateFirst = await http(browser.header, 'POST', '/api/users/me/password', { newPassword: PASSWORD })
  check('an ordinary account’s first password needs a fresh sign-in through its provider too', [403, 'SIGN_IN_AGAIN', false],
    [lateFirst.status, lateFirst.json?.code, (await http(browser.header, 'GET', '/api/users/me/sign-in')).json.hasPassword])
  const setPass = await http(freshAgain.header, 'POST', '/api/users/me/password', { newPassword: PASSWORD })
  sec = await http(browser.header, 'GET', '/api/users/me/sign-in')
  check('…with one, a password is set where there was none', [204, true], [setPass.status, sec.json.hasPassword])
  const withPass = await signIn(rinEmail)
  check('…which signs you in too', 200, withPass.status)

  const again = jar()
  const back = await through(again, rin)
  check('next time the provider signs you straight in', [null, true], [back.error, again.has('session_token')])
  // The ID token the provider returned (0.9.19, part ten): sealed with the instance's secret like the other tokens, and
  // handed back to the provider's end-session page, opened, when signing out
  const [kept] = await query(`select id_token, access_token from account where provider_id = 'mockid' and user_id = $1`, [made.id])
  const given = mock.idTokens[mock.idTokens.length - 1]
  check('the ID token is stored sealed, as the access token is', [true, false, false, true],
    [!!kept?.id_token, kept?.id_token?.includes('.'), kept?.id_token === given, !kept?.access_token?.startsWith('tok-')])
  const out = await http(again.header, 'POST', '/api/auth/sign-out', { disableRedirect: true })
  const hint = out.json?.url ? new URL(out.json.url) : null
  check('signing out: the provider’s end-session page, with the ID token as it was given for its hint', [200, `${ISSUER}/end-session`, given],
    [out.status, hint && `${hint.origin}${hint.pathname}`, hint?.searchParams.get('id_token_hint')])
  check('…and the session is gone', 401, (await http(again.header, 'GET', '/api/auth/me')).status)

  // ------------------------------------------------------------ an email that has an account (1.9)
  const meAt = { sub: `me-${T}`, email: me.email, email_verified: false, name: 'Me Elsewhere', preferred_username: 'me-x' }
  const mine = jar()
  const clash = await through(mine, meAt)
  check('an email that has an account: never joined up on its own', ['account_not_linked', false], [clash.error, mine.has('session_token')])
  check('…whether or not the provider confirmed it', 'exists', (await http(mine.header, 'GET', '/api/sign-in/pending')).json.pending.reason)
  const signedIn = mine.take(await http(mine.header, 'POST', '/api/auth/sign-in/email', { email: me.email, password: PASSWORD }))
  check('sign in with your password…', 200, signedIn.status)
  const linked = await through(mine, meAt, { path: '/api/auth/link-social', body: { callbackURL: `${ORIGIN}/settings/security?connected=mockid` } })
  check('…and it’s connected, asking nothing more right after', [null, `${ORIGIN}/settings/security?connected=mockid`], [linked.error, linked.location])
  check('connecting a provider makes no session, so it is no provider sign-in (0.9.13)', [true, false], await freshMarks(me.id))
  check('the waiting sign-in is cleared after connecting', 404, (await http(mine.header, 'GET', '/api/sign-in/pending')).status)
  const viaProvider = jar()
  await through(viaProvider, meAt)
  const whoIs = await http(viaProvider.header, 'GET', '/api/auth/me')
  check('now the provider signs you in to your account', me.id, whoIs.json?.user?.id)
  // A provider's sign-in never stands in for the password of an account that has one (0.9.13).
  emailSaved = await takeOverEmail()
  await setRank(me.id, 'admin')
  await notConfirmed(me)
  const byProvider = await http(viaProvider.header, 'PUT', '/api/instance/email', { ...MAILPIT_SMTP, from: `Slandr Test <no-reply-${T}@test.local>` })
  check('an account with a password, signed in through its provider, is still asked to confirm', [403, 'CONFIRM_FIRST', true], [byProvider.status, byProvider.json?.code, byProvider.json?.hasPassword])
  const passkey = await http(viaProvider.header, 'GET', '/api/auth/passkey/generate-register-options')
  check('…and so is adding a passkey', 'CONFIRM_FIRST', passkey.json?.code)
  await restoreEmail(emailSaved)
  emailSaved = null
  await setRank(me.id, 'host')

  const theirs = jar()
  theirs.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: other.email, password: PASSWORD }))
  const taken = await through(theirs, meAt, { path: '/api/auth/link-social', body: { callbackURL: `${ORIGIN}/settings/security` } })
  check('a provider account can’t connect to a second account here', 'account_already_linked_to_different_user', taken.error)
  // A provider you already have, connected again (0.9.10: Discord asked for one more scope), asks nothing only right after
  // signing in: otherwise anyone holding the session could connect a second account of it of their own (0.9.13).
  await notConfirmed(me)
  const again2 = await http(mine.header, 'POST', '/api/auth/link-social', { provider: 'mockid', callbackURL: `${ORIGIN}/settings/security` })
  check('connecting a provider you already have asks for your password when you have not just signed in', [400, 'INVALID_PASSWORD'], [again2.status, again2.json?.code])
  check('nothing was moved', 1, (await query(`select 1 from account where provider_id = 'mockid' and user_id = $1`, [me.id])).length)
  // An account an Admin deactivated for abuse, signed in again (the Reactivate page's session), connects a second provider
  // account (0.10.0 F9, "W0-4, extended"): refused before Better Auth, so the ban's signals still cover every way in
  const abuser = await signUp(P, 'abuser', 'Prov Abuser', { host: false })
  users.push(abuser)
  check('(an Admin deactivates them for abuse)', 204, (await http(admin.cookie, 'POST', `/api/instance/users/${abuser.id}/deactivate`, { forAbuse: true, reason: 'spam' })).status)
  const benched = jar()
  benched.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: abuser.email, password: PASSWORD }))
  abuser.cookie = benched.header
  const abuserAt = { sub: `abuser-${T}`, email: `${P}-abuser-elsewhere-${T}@test.local`, email_verified: true, name: 'Elsewhere', preferred_username: 'elsewhere' }
  const sneak = await through(benched, abuserAt, { path: '/api/auth/link-social', body: { callbackURL: `${ORIGIN}/settings/security?connected=mockid` } })
  check('a deactivated account can’t connect a provider: 403 DEACTIVATED, nothing connected', [403, 'DEACTIVATED', 0],
    [sneak.status, sneak.json?.code, (await query(`select 1 from account where provider_id = 'mockid' and user_id = $1`, [abuser.id])).length])

  // ------------------------------------------------------------ a kept secret stays with its issuer (0.9.13)
  // Another OpenID provider, somewhere else. Whatever a server sends its token endpoint, it remembers.
  elsewhere = await startMockOidc(4457)
  const gotSecret = () => elsewhere.mock.asked.some((a) => a.includes('s3cret'))
  const issuerNow = async () => (await query(`select issuer from sign_in_providers where id = 'mockid'`))[0]?.issuer
  const links = async () => (await query(`select user_id, issuer from account where provider_id = 'mockid' order by user_id`))
  const moved = await http(admin.cookie, 'PUT', '/api/instance/sign-in/mockid', { ...oidc, issuer: elsewhere.issuer, clientSecret: '' })
  // (A server that takes it restarts, and would send the secret at the next sign-in: wait for it, so the check below is of that.)
  if (moved.status === 202) { await restarted(true); admin.cookie = (await signIn(admin.email)).cookie }
  check('another issuer with the secret left empty is refused, saying why', [400, 'Enter the client secret again: the issuer’s address changed.'], [moved.status, moved.json?.message])
  check('…and nothing was saved', ISSUER, await issuerNow())
  await through(jar(), rin)
  check('…so signing in sends the secret nowhere new', [false, 0], [gotSecret(), elsewhere.mock.asked.length])
  const slash = await http(admin.cookie, 'PUT', '/api/instance/sign-in/mockid', { ...oidc, issuer: `${ISSUER}/`, clientSecret: '', enabled: false })
  check('the same issuer written with a slash at its end is the same issuer: nobody is disconnected', [202, undefined], [slash.status, slash.json?.disconnected])
  check('…back without it', true, await restarted(false))
  admin.cookie = (await signIn(admin.email)).cookie
  check('connections are kept while it’s off, each with the issuer it was connected through (0.9.18)', [ISSUER, ISSUER], (await links()).map((l) => l.issuer))

  // ------------------------------------------------------------ a connection belongs to its issuer (0.9.18)
  // Better Auth matches a sign-in by the provider's id and the person's id there, so an issuer re-pointed under the
  // same id (or a provider removed and added again with the same name somewhere else) could sign in as anyone who
  // connected the first one. Their connections go instead: when it is saved, and whenever the server starts.
  // The server's start is seen by saving another provider (Google, turned off), which restarts it: only where Google
  // isn't set up, so a real one is never touched
  if (!(await query(`select 1 from sign_in_providers where id = 'google'`)).length) {
    madeGoogle = true
    const sinceAudit = new Date()
    const strayId = `acc-stray-${T}`
    await query(`insert into account (id, account_id, provider_id, user_id, issuer, created_at, updated_at) values ($1, $2, 'mockid', $3, 'http://localhost:4999', now(), now())`, [strayId, `stray-${T}`, other.id])
    // …and someone for whom that connection was the only way in: no password, nothing else
    const lone = await signUp(P, 'lone', 'Prov Lone')
    users.push(lone)
    await query(`delete from account where user_id = $1`, [lone.id])
    await query(`insert into account (id, account_id, provider_id, user_id, issuer, created_at, updated_at) values ($1, $2, 'mockid', $3, 'http://localhost:4999', now(), now())`, [`${strayId}-lone`, `stray-lone-${T}`, lone.id])
    // Saving another provider changes nothing of Mockid's: only the server's start drops the stray connection
    const google = await http(admin.cookie, 'PUT', '/api/instance/sign-in/google', { kind: 'google', clientId: 'x', clientSecret: 'y', enabled: false })
    check('(another provider saved, which restarts the server)', 202, google.status)
    let strayGone = false
    for (let i = 0; i < 90 && !strayGone; i++) { await sleep(500); strayGone = !(await query(`select 1 from account where id = $1`, [strayId])).length }
    check('a connection made through another issuer is dropped as the server starts', true, strayGone)
    await restarted(false)
    admin.cookie = (await signIn(admin.email)).cookie
    const [auto] = await query(`select actor_id, details from audit_log where action = 'sign-in.connections-dropped' and created_at > $1 order by created_at limit 1`, [sinceAudit])
    check('…in the audit log, done by nobody', [null, 'Mockid', 2, true], [auto?.actor_id, auto?.details?.name, auto?.details?.people, auto?.details?.auto])
    const noticeOf = async (u) => (await query(`select text, data->>'subject' as subject from user_notices where user_id = $1 and kind = 'sign-in' order by created_at desc limit 1`, [u.id]))[0]
    const toldOther = await noticeOf(other), toldLone = await noticeOf(lone)
    check('…each person told, about this provider, the others’ connections kept', ['sign-in:mockid', true, 2], [toldOther?.subject, /Connect it again/.test(toldOther?.text ?? ''), (await links()).length])
    const [{ email_enabled: mailOn }] = await query(`select email_enabled from instance_settings where id = 1`)
    check('…and whoever had no other way in is told how to get a password, not to connect it again', [true, false, true],
      [/your only way to sign in/.test(toldLone?.text ?? ''), /Connect it again under Your account/.test(toldLone?.text ?? ''), mailOn ? /Forgot password/.test(toldLone?.text ?? '') : /ask an Admin for a reset link/.test(toldLone?.text ?? '')])
    await http(admin.cookie, 'DELETE', '/api/instance/sign-in/google')
    await sleep(4000)
    await restarted(false)
    admin.cookie = (await signIn(admin.email)).cookie
    madeGoogle = false
  }

  check('the first issuer on again, its connections kept', [202, undefined], (({ status, json }) => [status, json?.disconnected])(await http(admin.cookie, 'PUT', '/api/instance/sign-in/mockid', { ...oidc, clientSecret: '' })))
  check('…and back', true, await restarted(true))
  admin.cookie = (await signIn(admin.email)).cookie
  const before = jar()
  await through(before, rin)
  check('…where they still sign in', true, before.has('session_token'))

  const repointed = await http(admin.cookie, 'PUT', '/api/instance/sign-in/mockid', { ...oidc, issuer: elsewhere.issuer, clientSecret: 'an0ther' })
  check('with its secret entered, another issuer is accepted, and the two who connected the first are disconnected', [202, elsewhere.issuer, 2, 0],
    [repointed.status, await issuerNow(), repointed.json?.disconnected, (await links()).length])
  const [byAdmin] = await query(`select actor_id, details from audit_log where action = 'sign-in.connections-dropped' and actor_id = $1 order by created_at desc limit 1`, [admin.id])
  check('…in the audit log, by whoever saved it, with where it signs in now', ['Mockid', elsewhere.issuer, 2], [byAdmin?.details?.name, byAdmin?.details?.issuer, byAdmin?.details?.people])
  check('…each of them told', [true, true], await Promise.all([rinEmail, me.email].map(async (email) => (await http((await signIn(email)).cookie, 'GET', '/api/users/me/notices')).json.notices.some((n) => n.kind === 'sign-in'))))
  check('…and the server came back with it', true, await restarted(true))
  admin.cookie = (await signIn(admin.email)).cookie
  elsewhere.mock.who = rin
  const takeover = jar()
  const tried = await through(takeover, rin)
  check('the new issuer, answering for the same person, can’t sign in as them', [false, true], [takeover.has('session_token'), !!tried.error])
  check('…which is sent the secret entered for it, and never the old one', [true, false], [elsewhere.mock.asked.some((a) => a.includes('an0ther')), gotSecret()])
  check('the first issuer again, with its secret', [202, undefined], (({ status, json }) => [status, json?.disconnected])(await http(admin.cookie, 'PUT', '/api/instance/sign-in/mockid', oidc)))
  check('…and back', true, await restarted(true))
  admin.cookie = (await signIn(admin.email)).cookie
  const dropped = jar()
  await through(dropped, rin)
  check('a dropped connection doesn’t come back with its issuer: it is connected again from Security', false, dropped.has('session_token'))

  // Removed, then added again with the same name somewhere else
  const rj = jar()
  rj.take(await http(null, 'POST', '/api/auth/sign-in/email', { email: rinEmail, password: PASSWORD }))
  const reconnected = await through(rj, rin, { path: '/api/auth/link-social', body: { callbackURL: `${ORIGIN}/settings/security?connected=mockid` } })
  check('connected again, through the issuer it has now', [null, [ISSUER]], [reconnected.error, (await links()).map((l) => l.issuer)])
  // An ID token kept as it came before 0.9.19 is sealed as the server starts
  const plainToken = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJvbGQifQ.c2lnbmVk'
  await query(`update account set id_token = $1 where provider_id = 'mockid' and user_id = $2`, [plainToken, made.id])
  check('removing it keeps the connection', [202, 1], [(await http(admin.cookie, 'DELETE', '/api/instance/sign-in/mockid')).status, (await links()).length])
  await sleep(4000)
  await restarted(false)
  // (the server seals them after it starts answering, app.ts: wait for it, as CI's slower runner needs)
  let resealed
  for (const end = Date.now() + 10_000; Date.now() < end; await sleep(200)) {
    ;[resealed] = await query(`select id_token from account where provider_id = 'mockid' and user_id = $1`, [made.id])
    if (resealed?.id_token && resealed.id_token !== plainToken) break
  }
  check('an ID token stored as it came is sealed as the server starts', [true, false], [!!resealed?.id_token && resealed.id_token !== plainToken, resealed?.id_token?.includes('.')])
  admin.cookie = (await signIn(admin.email)).cookie
  const readded = await http(admin.cookie, 'POST', '/api/instance/sign-in', { ...oidc, issuer: elsewhere.issuer, clientSecret: 'an0ther' })
  check('added again with the same name somewhere else: the connection made with the old one goes', [202, 1, 0], [readded.status, readded.json?.disconnected, (await links()).length])
  check('…and back', true, await restarted(true))
  admin.cookie = (await signIn(admin.email)).cookie
  const again3 = jar()
  await through(again3, rin)
  check('…so the issuer there can’t sign in as them either', false, again3.has('session_token'))

  // ------------------------------------------------------------ off, then removed
  const off = await http(admin.cookie, 'PUT', '/api/instance/sign-in/mockid', { ...oidc, issuer: elsewhere.issuer, clientSecret: '', enabled: false })
  check('turning it off keeps the secret and restarts', 202, off.status)
  check('the server came back without it', true, await restarted(false))
  admin.cookie = (await signIn(admin.email)).cookie
  const gone = await http(null, 'POST', '/api/auth/sign-in/social', { provider: 'mockid', callbackURL: `${ORIGIN}/` })
  check('its button is gone, and it no longer signs in', true, gone.status >= 400)
  const removed = await http(admin.cookie, 'DELETE', '/api/instance/sign-in/mockid')
  check('removing it', [202, 0], [removed.status, (await query(`select 1 from sign_in_providers where id = 'mockid'`)).length])
  await sleep(4000)
  await restarted(false)
} finally {
  await query(`update instance_settings set about = $1 where id = 1`, [aboutBefore.about])
  if (emailSaved) await restoreEmail(emailSaved)
  if (madeGoogle) await query(`delete from sign_in_providers where id = 'google'`)
  if ((await query(`select 1 from sign_in_providers where id = 'mockid'`)).length) {
    await query(`delete from sign_in_providers where id = 'mockid'`)
    console.log('(removed the Mockid provider: restart the server to drop it)')
  }
  if (invite) await deleteInvite(invite.id)
  const [owner] = users
  if (server && owner) await http((await signIn(owner.email)).cookie, 'DELETE', `/api/servers/${server.id}`)
  for (const u of users) {
    const res = await deleteAccount({ ...u, cookie: (await signIn(u.email)).cookie })
    if (res.status !== 200 && u.id) await query(`delete from "user" where id = $1`, [u.id])
  }
  await query(`delete from account where provider_id = 'mockid'`)
  await query(`update instance_settings set open_registration = $1 where id = 1`, [settings.open_registration])
  provider.close()
  elsewhere?.close()
}
await finish()
