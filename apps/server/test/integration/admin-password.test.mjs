// Admins and the Creator hold a password (0.9.13). "Confirm it's you" asks an
// account with no password to sign in again through its provider, which a
// borrowed session could get round (set a first password, connect a provider,
// add a passkey). So an account whose instance role can open Instance admin,
// and the Creator, must have a password: such a role is not given to an
// account without one; one that holds it already cannot use Instance admin
// until it sets one; setting that first password needs a fresh sign-in through
// its provider; and its password cannot be removed. Since 0.9.18 everyone's
// first password needs that fresh sign-in; the rest is as before for everyone else.
// Accounts without a password are made here by removing a test account's own
// password row; a fresh provider sign-in is stood in for by its mark in Redis
// (the mark itself is proved with a real provider in sign-in-providers.test.mjs).
import { createRequire } from 'node:module'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, connect, sleep, T, REPO, PASSWORD, envVar, setRank, takeOverEmail, restoreEmail, emailOn, emailOff, waitForMail, notConfirmed } from './helpers.mjs'
// The built shared package (CI builds it before the suites; the source can't be loaded by Node alone since it imports
// its i18n with .js paths, 0.9.20)
const { INSTANCE_ADMIN_PERMISSIONS } = await import('@slandr/shared')

const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))

const P = 'it-mail-adminpw'
await cleanupLeftovers(P)

const said = (r) => r.json?.message ?? r.json?.error
const noPassword = (u) => query(`delete from account where user_id = $1 and provider_id = 'credential'`, [u.id])
const hasPassword = async (u) => (await query(`select 1 from account where user_id = $1 and provider_id = 'credential' and password is not null`, [u.id])).length === 1
const providerFresh = async (u) => { for (const s of await query(`select id from session where user_id = $1`, [u.id])) await redis.set(`auth:fresh-provider:${s.id}`, '1', 'EX', 300) }
const roleOf = async (u) => (await query(`select r.builtin from "user" x left join instance_roles r on r.id = x.instance_role_id where x.id = $1`, [u.id]))[0]?.builtin ?? null
const LOCKED = 'Set a password to use the Control panel. You can set one under Your account → Security.'

const users = []
let savedEmail
try {
  const C = await signUp(P, 'c', 'Cleo Creator'), A = await signUp(P, 'a', 'Ari Admin'), X = await signUp(P, 'x', 'Xan Nopass'),
    Y = await signUp(P, 'y', 'Yui Plain'), Z = await signUp(P, 'z', 'Zed Keeper')
  users.push(C, A, X, Y, Z)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  await setRank(A.id, 'admin'); await setRank(Z.id, 'admin')
  const [{ id: adminRole }] = await query(`select id from instance_roles where builtin = 'admin'`)
  const [{ id: hostRole }] = await query(`select id from instance_roles where builtin = 'host'`)
  await noPassword(X)
  await noPassword(Y)
  // Each signs in through a provider that is on (0.9.18: one with nothing left to sign in with is another case, below)
  await query(`insert into sign_in_providers (id, kind, name, issuer, client_id, client_secret, enabled) values ('mockon', 'oidc', 'Mock On', 'http://localhost:4999', 'x', 'x', true) on conflict (id) do nothing`)
  for (const u of [X, Y]) await query(`insert into account (id, account_id, provider_id, user_id, issuer) values ($1, $2, 'mockon', $3, 'http://localhost:4999')`, [`acc-on-${u.id}`, `mockon-${u.id}`, u.id])

  // ------------------------------------------------------------ giving a role that runs the instance
  let r = await http(C.cookie, 'PATCH', `/api/instance/users/${X.id}`, { roleId: adminRole })
  check('a role that opens Instance admin is not given to an account with no password, and says why', [400, 'PASSWORD_NEEDED', 'Xan Nopass needs a password before they can hold Admin: they can set one under Security.', 'host'],
    [r.status, r.json?.code, said(r), await roleOf(X)])
  r = await http(C.cookie, 'PATCH', `/api/instance/users/${X.id}`, { roleId: hostRole })
  check('…a role that only hosts is given as before', [204, 'host'], [r.status, await roleOf(X)])
  r = await http(C.cookie, 'GET', '/api/instance/users')
  check('the Users page says who has a password', [false, true], [r.json?.users?.find((u) => u.id === X.id)?.hasPassword, r.json?.users?.find((u) => u.id === A.id)?.hasPassword])

  // ------------------------------------------------------------ an Admin who already holds it, with no password
  await setRank(X.id, 'admin')
  r = await http(X.cookie, 'GET', '/api/instance/users')
  check('an Admin with no password cannot use Instance admin, and is told what to do', [403, 'PASSWORD_FIRST', LOCKED], [r.status, r.json?.code, said(r)])
  const me = (await http(X.cookie, 'GET', '/api/instance/me')).json?.access
  check('…their access says so, with nothing administrative in it', [true, 0], [me?.passwordFirst, (me?.permissions ?? -1) & INSTANCE_ADMIN_PERMISSIONS])
  r = await http(X.cookie, 'PATCH', `/api/instance/users/${Y.id}`, { roleId: hostRole })
  check('…and they change nobody', 403, r.status)
  const made = await http(X.cookie, 'POST', '/api/servers', { name: `Mine ${T}` })
  check('…everything else works as before (their own server)', 201, made.status)
  if (made.json?.server) await http(X.cookie, 'DELETE', `/api/servers/${made.json.server.id}`)
  r = await http(C.cookie, 'POST', `/api/instance/users/${X.id}/make-creator`)
  check('the Creator is not handed to an account with no password', [400, 'PASSWORD_NEEDED', 'Xan Nopass needs a password before they can be the Creator: they can set one under Security.'], [r.status, r.json?.code, said(r)])

  // ------------------------------------------------------------ their first password
  r = await http(X.cookie, 'POST', '/api/users/me/password', { newPassword: PASSWORD })
  check('an Admin’s first password needs a fresh sign-in through their provider', [403, 'SIGN_IN_AGAIN', false], [r.status, r.json?.code, await hasPassword(X)])
  await providerFresh(X)
  const xSocket = await connect(X)
  let accessTold = 0
  xSocket.on('instance:access', () => accessTold++)
  r = await http(X.cookie, 'POST', '/api/users/me/password', { newPassword: PASSWORD })
  check('…with one, it is set, and Instance admin opens', [204, true, 200], [r.status, await hasPassword(X), (await http(X.cookie, 'GET', '/api/instance/users')).status])
  for (let i = 0; i < 30 && !accessTold; i++) await sleep(100)
  check('…and their open tabs are told at once (the page saying to set one goes)', true, accessTold > 0)
  xSocket.disconnect()

  // An empty password is no password, everywhere (0.9.13)
  await query(`update account set password = '' where user_id = $1 and provider_id = 'credential'`, [X.id])
  r = await http(X.cookie, 'GET', '/api/instance/users')
  check('an empty password counts as none: Instance admin asks for one', [403, 'PASSWORD_FIRST'], [r.status, r.json?.code])
  await query(`delete from account where user_id = $1 and provider_id = 'credential'`, [X.id])
  await providerFresh(X)
  check('(a real one again)', 204, (await http(X.cookie, 'POST', '/api/users/me/password', { newPassword: PASSWORD })).status)
  // Since 0.9.18 everyone's first password needs that fresh sign-in, not only an account that runs the instance: a
  // borrowed session could give any account one and then Confirm it's you with it
  r = await http(Y.cookie, 'POST', '/api/users/me/password', { newPassword: PASSWORD })
  check('anyone else’s first password needs the fresh sign-in too (0.9.18), and says so', [403, 'SIGN_IN_AGAIN', 'A first password needs a fresh sign-in. Sign out, sign in again the way you usually do, and set it within 5 minutes.', false],
    [r.status, r.json?.code, said(r), await hasPassword(Y)])
  await providerFresh(Y)
  r = await http(Y.cookie, 'POST', '/api/users/me/password', { newPassword: PASSWORD })
  check('…with one, it is set', [204, true], [r.status, await hasPassword(Y)])
  r = await http(Y.cookie, 'POST', '/api/users/me/password', { newPassword: PASSWORD })
  check('…and a second one is Change password’s, whatever the sign-in', [400, 'You already have a password. Change it instead.'], [r.status, said(r)])

  // ------------------------------------------------------------ the Creator with no password
  await noPassword(C)
  // Should the lock ever give way, this save goes to the instance's email settings: taken over and put back as the email suites do
  savedEmail = await takeOverEmail()
  r = await http(C.cookie, 'PUT', '/api/instance/email', { host: 'localhost', port: 1025, encryption: 'none', from: `T <t-${T}@test.local>` })
  check('a Creator with no password cannot use Instance admin either', [403, 'PASSWORD_FIRST'], [r.status, r.json?.code])
  check('…and is still the Creator', true, (await http(C.cookie, 'GET', '/api/instance/me')).json?.access?.isCreator)
  await providerFresh(C)
  check('(the Creator sets one)', 204, (await http(C.cookie, 'POST', '/api/users/me/password', { newPassword: PASSWORD })).status)

  // ------------------------------------------------------------ a password is not removed
  // Better Auth names an account to unlink by its own row id
  await query(`insert into account (id, account_id, provider_id, user_id) values ($1, $2, 'mockkeep', $3)`, [`acc-${T}`, `mockkeep-${T}`, Z.id])
  const [{ id: credentialRow }] = await query(`select id from account where user_id = $1 and provider_id = 'credential'`, [Z.id])
  r = await http(Z.cookie, 'POST', '/api/auth/unlink-account', { accountId: credentialRow })
  check('an Admin’s password cannot be removed', [403, 'PASSWORD_KEPT', true], [r.status, r.json?.code, await hasPassword(Z)])
  r = await http(Z.cookie, 'POST', '/api/auth/unlink-account', { accountId: `acc-${T}` })
  check('…while another way in can be, as before', [200, 0], [r.status, (await query(`select 1 from account where user_id = $1 and provider_id = 'mockkeep'`, [Z.id])).length])
  // Anyone else may still remove their password while they have another way in (what Better Auth does, and would do
  // for an Admin without the rule above)
  await query(`insert into account (id, account_id, provider_id, user_id) values ($1, $2, 'mockkeep', $3)`, [`acc-y-${T}`, `mockkeep-y-${T}`, Y.id])
  const [{ id: yCredential }] = await query(`select id from account where user_id = $1 and provider_id = 'credential'`, [Y.id])
  r = await http(Y.cookie, 'POST', '/api/auth/unlink-account', { accountId: yCredential })
  check('…and anyone else may remove a password while they have another way in, as before', [200, false], [r.status, await hasPassword(Y)])

  // ------------------------------------------------------------ nothing left to sign in with (0.9.18)
  // An account whose only connection was dropped (its provider moved to another issuer) or whose provider was turned
  // off has no password, no passkey and no provider to sign in again through. Its first password comes by email when
  // email is on (a link to its own address, as Forgot password sends), and from an Admin's reset link when it's off.
  const L = await signUp(P, 'l', 'Lou Lone'), K = await signUp(P, 'k', 'Kit Kept')
  users.push(L, K)
  await noPassword(L); await noPassword(K)
  await query(`insert into account (id, account_id, provider_id, user_id, issuer) values ($1, $2, 'mockon', $3, 'http://localhost:4999')`, [`acc-k-${T}`, `mockon-k-${T}`, K.id])
  await query(`insert into account (id, account_id, provider_id, user_id) values ($1, $2, 'mockgone', $3)`, [`acc-l-${T}`, `mockgone-l-${T}`, L.id])
  await emailOff()
  await notConfirmed(L)
  r = await http(K.cookie, 'POST', '/api/users/me/password', { newPassword: PASSWORD })
  check('with a provider still on, a first password still needs a fresh sign-in through it', [403, 'SIGN_IN_AGAIN'], [r.status, r.json?.code])
  r = await http(L.cookie, 'POST', '/api/users/me/password', { newPassword: PASSWORD })
  check('with nothing left to sign in with and email off: ask an Admin for a reset link', [403, 'ASK_ADMIN', false], [r.status, r.json?.code, await hasPassword(L)])
  r = await http(L.cookie, 'POST', '/api/bots', { name: 'Lone Bot' })
  check('…and Confirm it’s you says so, not "sign in again"', [403, 'CONFIRM_FIRST', true, false], [r.status, r.json?.code, r.json?.stranded, r.json?.emailOn])
  r = await http(L.cookie, 'GET', '/api/auth/passkey/generate-register-options')
  check('…as does adding a passkey: a password first', [403, 'PASSWORD_FIRST_NEEDED'], [r.status, r.json?.code])
  await emailOn(`Slandr Test <no-reply-${T}@test.local>`)
  r = await http(L.cookie, 'POST', '/api/bots', { name: 'Lone Bot' })
  check('with email on, Confirm it’s you says a link can come by email', [true, true], [r.json?.stranded, r.json?.emailOn])
  r = await http(L.cookie, 'POST', '/api/users/me/password', { newPassword: PASSWORD })
  check('…and Set a password sends a link to choose one to the account’s own address, setting nothing itself', [202, 'LINK_SENT', L.email, false], [r.status, r.json?.code, r.json?.sentTo, await hasPassword(L)])
  check('…which arrives', true, (await waitForMail(L.email, 1, 8000)).some((m) => /reset-password\?token=/.test(m.text ?? '')))
  await emailOff()
  await query(`delete from account where provider_id in ('mockon', 'mockgone')`)
  await query(`delete from sign_in_providers where id = 'mockon'`)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  await query(`delete from account where provider_id in ('mockon', 'mockgone')`)
  await query(`delete from sign_in_providers where id = 'mockon'`)
  if (savedEmail) await restoreEmail(savedEmail)
  for (const u of users) {
    await query(`update "user" set role = 'member' where id = $1`, [u.id])
    // A test account with no password is given one back, so it can be deleted as any other
    if (!(await query(`select 1 from account where user_id = $1 and provider_id = 'credential'`, [u.id])).length) {
      await providerFresh(u)
      await http(u.cookie, 'POST', '/api/users/me/password', { newPassword: PASSWORD })
    }
    const res = await deleteAccount(u)
    if (res.status !== 200) await query(`delete from "user" where id = $1`, [u.id])
  }
  redis.disconnect()
}
await finish()
