// 0.10.0 (S61): only the Better Auth endpoints Slandr uses answer over HTTP (lib/authPaths.ts). The others (a provider's
// tokens, the session list with its tokens, sign-outs that skip Slandr's own steps, a password check with no count, the
// authenticator's secret) are 404 before Better Auth runs, asked with a signed-in cookie and the instance's Origin so
// only the list can refuse them. What the app uses still answers.
import { check, finish, cleanupLeftovers, signUp, signIn, deleteAccount, http, query, PASSWORD } from './helpers.mjs'

const P = 'it-ae'
await cleanupLeftovers(P)
const users = []
try {
  const A = await signUp(P, 'a', 'Ae Person')
  users.push(A)
  const other = await signIn(A.email)
  const [own] = await query(`select id, token from session where user_id = $1 order by created_at limit 1`, [A.id])
  const rows = async () => JSON.stringify(await query(`select id, updated_at, expires_at from session where user_id = $1 order by id`, [A.id]))
  const before = await rows()
  const closed = [
    ['GET', '/api/auth/list-sessions'],
    ['POST', '/api/auth/get-access-token', { providerId: 'discord' }],
    ['POST', '/api/auth/refresh-token', { providerId: 'discord' }],
    ['GET', '/api/auth/account-info'],
    ['GET', '/api/auth/list-accounts'],
    ['POST', '/api/auth/update-session', {}],
    ['POST', '/api/auth/verify-password', { password: PASSWORD }],
    ['GET', '/api/auth/delete-user/callback?token=x'],
    ['GET', '/api/auth/reset-password/x'],
    ['POST', '/api/auth/two-factor/get-totp-uri', { password: PASSWORD }],
    ['POST', '/api/auth/two-factor/send-otp', {}],
    ['POST', '/api/auth/two-factor/verify-otp', { code: '123456' }],
    // the same with a trailing slash
    ['GET', '/api/auth/list-sessions/'],
    // (last: before 0.10.0 they signed this session out)
    ['POST', '/api/auth/revoke-other-sessions', {}],
    ['POST', '/api/auth/revoke-session', { token: own.token }],
    ['POST', '/api/auth/revoke-sessions', {}],
  ]
  const answers = []
  for (const [method, path, body] of closed) {
    const res = await http(other.cookie, method, path, body)
    answers.push([method, path, res.status, JSON.stringify(res.json ?? '').slice(0, 60)])
    console.log(`  ${method} ${path}: ${res.status}${res.status === 200 ? ` ${JSON.stringify(res.json).slice(0, 70)}` : ''}`)
  }
  check('every closed path answers 404', closed.map(() => 404), answers.map((a) => a[2]))
  check('…list-sessions handed out no session token', false, answers.some((a) => a[3].includes(own.token.slice(0, 12))))
  check('…and Better Auth did nothing: both sessions still there', 2, (await query(`select count(*)::int as n from session where user_id = $1`, [A.id]))[0].n)
  check('…their rows unchanged (update-session wrote nothing)', before, await rows())
  check('a GET to a POST-only path is 404 too', 404, (await http(other.cookie, 'GET', '/api/auth/sign-in/email')).status)
  check('a made-up path: 404', 404, (await http(other.cookie, 'POST', '/api/auth/no-such-thing', {})).status)

  // What the app uses still answers
  check('get-session', 200, (await http(other.cookie, 'GET', '/api/auth/get-session')).status)
  check('update-user', 200, (await http(other.cookie, 'POST', '/api/auth/update-user', { bio: 'Still here.' })).status)
  check('a passkey\'s options (after Confirm it\'s you)', [204, 200], [(await http(other.cookie, 'POST', '/api/users/me/reauth', { password: PASSWORD })).status, (await http(other.cookie, 'GET', '/api/auth/passkey/generate-register-options')).status])
  check('the list of passkeys', 200, (await http(other.cookie, 'GET', '/api/auth/passkey/list-user-passkeys')).status)
  // Its own answer, not followed: in production Better Auth's error page sends on to the instance's root, which only
  // nginx serves (the API alone answers 404 there)
  check('a provider\'s callback reaches Better Auth (an unknown one: its own redirect, not a 404)', true, [301, 302, 307, 308].includes((await fetch(`${process.env.API_URL ?? 'http://localhost:3000'}/api/auth/callback/nobody?code=x&state=y`, { redirect: 'manual' })).status))
  check('the old OIDC callback address still sends on', true, [301, 302, 307, 308].includes((await fetch(`${process.env.API_URL ?? 'http://localhost:3000'}/api/auth/oauth2/callback/nobody?code=x`, { redirect: 'manual' })).status))
  check('Better Auth\'s ok', 200, (await http(null, 'GET', '/api/auth/ok')).status)
  check('signing out', 200, (await http(other.cookie, 'POST', '/api/auth/sign-out', {})).status)
} finally {
  for (const u of users) await deleteAccount(u)
}
await finish()
