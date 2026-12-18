// 0.10.0 (S22, S60): every password asked of someone already signed in counts wrong ones per account, across every path
// and session: 10 in 15 minutes, then 429 TOO_MANY_PASSWORDS without hashing anything, whatever RATE_LIMITS says. And
// Delete account always asks for the password of an account that has one (Better Auth asked for none for a day after a
// sign-in); one with no password needs a fresh sign-in through its provider.
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, signIn, deleteAccount, http, query, takeOverEmail, restoreEmail, emailOn, clearResetLimits, sleep, envVar, PASSWORD, REPO } from './helpers.mjs'

const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const P = 'it-pw'
await cleanupLeftovers(P)
const users = []
const emailRow = await takeOverEmail()
const WRONG = 'not-the-password-1'
const timed = async (fn) => { const a = performance.now(); const r = await fn(); return { ...r, ms: performance.now() - a } }
const codeOf = (r) => r.json?.code
const tally = (rs) => rs.reduce((m, r) => { const k = `${r.status}${codeOf(r) ? ` ${codeOf(r)}` : ''}`; m[k] = (m[k] ?? 0) + 1; return m }, {})

try {
  await emailOn(`Slandr Test <no-reply-pw-${Date.now()}@test.local>`)
  // ------------------------------------------------------------ 50 wrong passwords over eight paths, five sessions
  const X = await signUp(P, 'x', 'Pw Target')
  users.push(X)
  const sessions = [X.cookie]
  for (let i = 0; i < 4; i++) sessions.push((await signIn(X.email)).cookie)
  const paths = [
    (c) => http(c, 'POST', '/api/users/me/reauth', { password: WRONG }),
    (c) => http(c, 'POST', '/api/users/me/deactivate', { password: WRONG }),
    (c) => http(c, 'POST', '/api/users/me/erase', { password: WRONG }),
    (c) => http(c, 'POST', '/api/auth/change-password', { currentPassword: WRONG, newPassword: 'another-password-9' }),
    (c) => http(c, 'POST', '/api/auth/delete-user', { password: WRONG }),
    (c) => http(c, 'POST', '/api/auth/two-factor/enable', { password: WRONG }),
    (c) => http(c, 'POST', '/api/auth/change-email', { newEmail: `pw-new-${Date.now()}@test.local`, password: WRONG }),
    (c) => http(c, 'POST', '/api/auth/link-social', { provider: 'google', password: WRONG }),
  ]
  // Sessions that didn't just sign in (connecting a provider asks no password right after a sign-in), and Change email's
  // own per-address limit on links cleared, so every one of the 50 is a password check
  for (const { id } of await query(`select id from session where user_id = $1`, [X.id])) await redis.del(`auth:fresh:${id}`)
  await clearResetLimits()
  const attempts = await Promise.all(Array.from({ length: 50 }, (_, i) => timed(() => paths[i % paths.length](sessions[i % sessions.length]))))
  const refused = attempts.filter((r) => r.status === 429 && codeOf(r) === 'TOO_MANY_PASSWORDS')
  // (a wrong password's answer: Better Auth's and Slandr's hooks 400 INVALID_PASSWORD, Deactivate and Erase 403)
  const checkedWrong = attempts.filter((r) => (r.status === 400 && codeOf(r) === 'INVALID_PASSWORD') || r.status === 403)
  console.log(`  50 wrong passwords at once: ${JSON.stringify(tally(attempts))}`)
  check('50 wrong passwords over eight paths and five sessions: at most 10 checked', true, checkedWrong.length <= 10)
  check('…the rest are 429 TOO_MANY_PASSWORDS (at least 40)', true, refused.length >= 40)
  check('…nothing else', 50, checkedWrong.length + refused.length)
  check('…with Retry-After\'s words', 'Too many wrong passwords. Wait a while (up to 15 minutes), then try again.', refused[0]?.json?.message)
  check('the account is still there, its password unchanged, no deactivation', [1, null, null], await query(`select count(*)::int as n, max(deactivated_at) as d, max(erasing_at) as e from "user" where id = $1`, [X.id]).then(([r]) => [r.n, r.d, r.e]))

  // Each refusal costs no hashing: timed one at a time, beside a right password's check on another account
  const after = []
  for (let i = 0; i < 10; i++) after.push(await timed(() => http(sessions[i % 5], 'POST', '/api/users/me/reauth', { password: WRONG })))
  const sorted = after.map((r) => r.ms).sort((a, b) => a - b)
  const Y = await signUp(P, 'y', 'Pw Neighbour')
  users.push(Y)
  const right = []
  for (let i = 0; i < 5; i++) right.push(await timed(() => http(Y.cookie, 'POST', '/api/users/me/reauth', { password: PASSWORD })))
  const rightSorted = right.map((r) => r.ms).sort((a, b) => a - b)
  console.log(`  a refusal: median ${sorted[5].toFixed(1)} ms, slowest ${sorted[9].toFixed(1)} ms; a right password checked: median ${rightSorted[2].toFixed(1)} ms`)
  check('ten more, one at a time: all 429', 10, after.filter((r) => r.status === 429).length)
  check('…each under 20 ms (nothing hashed)', true, sorted[9] < 20)
  check('the right password is refused too while the count holds', 429, (await http(X.cookie, 'POST', '/api/users/me/reauth', { password: PASSWORD })).status)
  check('another account at the same address confirms at once', [204, 204, 204, 204, 204], right.map((r) => r.status))

  // The window runs out (its TTL set to a second here, not waited out)
  await redis.expire(`limit:password:${X.id}`, 1)
  await sleep(1500)
  check('after the window: the right password works again', 204, (await http(X.cookie, 'POST', '/api/users/me/reauth', { password: PASSWORD })).status)
  check('…and the owner deactivates', 200, (await http(X.cookie, 'POST', '/api/users/me/deactivate', { password: PASSWORD })).status)
  const back = await signIn(X.email)
  check('…and reactivates', true, (await http(back.cookie, 'POST', '/api/users/me/reactivate')).json?.reactivated)
  X.cookie = back.cookie

  // Someone who mistypes three times, then types it right
  const Z = await signUp(P, 'z', 'Pw Typo')
  users.push(Z)
  const typos = []
  for (let i = 0; i < 3; i++) typos.push((await http(Z.cookie, 'POST', '/api/users/me/reauth', { password: WRONG })).status)
  typos.push((await http(Z.cookie, 'POST', '/api/users/me/reauth', { password: PASSWORD })).status)
  check('three typos then the right one: 400 400 400 204', [400, 400, 400, 204], typos)

  // A server's transfer counts with the rest
  const T1 = await signUp(P, 't1', 'Pw Owner'), T2 = await signUp(P, 't2', 'Pw Heir')
  users.push(T1, T2)
  const srv = (await http(T1.cookie, 'POST', '/api/servers', { name: 'Pw Server' })).json.server
  const code = (await http(T1.cookie, 'POST', `/api/servers/${srv.id}/invites`, {})).json.invite.code
  await http(T2.cookie, 'POST', `/api/invites/${code}/accept`)
  const transfer = () => http(T1.cookie, 'POST', `/api/servers/${srv.id}/transfer`, { toUserId: T2.id, phrase: `I relinquish the server unto Pw Heir`, password: WRONG })
  const tr = []
  for (let i = 0; i < 5; i++) tr.push((await http(T1.cookie, 'POST', '/api/users/me/reauth', { password: WRONG })).status)
  for (let i = 0; i < 6; i++) tr.push((await transfer()).status)
  console.log(`  5 wrong on Confirm it's you, then 6 transfers: ${tr.join(' ')}`)
  check('a transfer\'s password counts with Confirm it\'s you: the 11th wrong is 429', 429, tr[10])

  // ------------------------------------------------------------ S60: Delete account with no password
  const ten = []
  for (let i = 0; i < 10; i++) ten.push(await signUp(P, `del${i}`, `Pw Delete ${i}`))
  users.push(...ten)
  const deletes = await Promise.all(ten.map((u) => http(u.cookie, 'POST', '/api/auth/delete-user', {})))
  console.log(`  10 delete-user {} on fresh password sessions: ${JSON.stringify(tally(deletes))}`)
  check('10 accounts signed in a minute ago, delete-user with no password: all 400 INVALID_PASSWORD', 10, deletes.filter((r) => r.status === 400 && codeOf(r) === 'INVALID_PASSWORD').length)
  check('…and all 10 accounts are still there', 10, (await query(`select count(*)::int as n from "user" where id = any($1)`, [ten.map((u) => u.id)]))[0].n)
  check('a wrong password: 400', 400, (await http(ten[0].cookie, 'POST', '/api/auth/delete-user', { password: WRONG })).status)
  check('the right password: the account goes', 200, (await http(ten[1].cookie, 'POST', '/api/auth/delete-user', { password: PASSWORD })).status)
  check('…gone', 0, (await query(`select count(*)::int as n from "user" where id = $1`, [ten[1].id]))[0].n)
  ten[1].id = null

  // An account with no password: a fresh sign-in through its provider, not a day-old session
  const N = ten[2]
  await query(`update account set password = null where user_id = $1 and provider_id = 'credential'`, [N.id])
  const [sess] = await query(`select id from session where user_id = $1`, [N.id])
  // (PASSWORD_FIRST_NEEDED when nothing else signs it in, as here: the same refusal, with the way out it has)
  const noPassword = await http(N.cookie, 'POST', '/api/auth/delete-user', {})
  check('no password, not just back from its provider: 403, sign in again (or set a password first)', [403, true], [noPassword.status, ['SIGN_IN_AGAIN', 'PASSWORD_FIRST_NEEDED'].includes(codeOf(noPassword))])
  check('…still there', 1, (await query(`select count(*)::int as n from "user" where id = $1`, [N.id]))[0].n)
  if (sess) await redis.set(`auth:fresh-provider:${sess.id}`, '1', 'EX', 300)
  check('just back from its provider: deleted', 200, (await http(N.cookie, 'POST', '/api/auth/delete-user', {})).status)
  N.id = null
} finally {
  await restoreEmail(emailRow)
  for (const u of users) {
    if (!u.id) continue
    await redis.del(`limit:password:${u.id}`)
    const mine = await http(u.cookie, 'GET', '/api/servers')
    for (const s of mine.json?.servers ?? []) if (s.ownerId === u.id) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
  redis.disconnect()
}
await finish()
