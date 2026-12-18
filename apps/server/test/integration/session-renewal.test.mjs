// Staying signed in: a session lasts thirty days from its last use. Used
// after a day it gets its thirty again, and the renewal reaches the browser's
// cookie as well as the session's row. (Until 0.9.13 a session lasted seven
// days and only the row was renewed: the check that reads the session on
// every request did it and threw the cookie away, so every browser was
// signed out a week after signing in, however much it was used.)
import { check, finish, http, query, signUp, signIn, deleteAccount, cleanupLeftovers, connect } from './helpers.mjs'

const P = 'it-renew'
await cleanupLeftovers(P)
const A = await signUp(P, 'a', 'Renew A')

// The session token is the cookie's value up to its signature.
const token = decodeURIComponent(A.cookie.match(/session_token=([^;]+)/)[1]).split('.')[0]
const DAY = 86_400_000
const daysLeft = async () => Math.round(((await query(`select expires_at from session where token = $1`, [token]))[0].expires_at - Date.now()) / DAY * 10) / 10
const LIFE = 30
// Two days since it was last renewed: 28 of its 30 left.
const age = () => query(`update session set expires_at = now() + interval '28 days', updated_at = now() - interval '2 days' where token = $1`, [token])
const renewal = (res) => res.setCookie.filter((c) => /session_token=[^;]/.test(c) && new RegExp(`Max-Age=${LIFE * 86_400}\\b`, 'i').test(c)).length

try {
  // ------------------------------------------------------------ nothing to renew yet
  const fresh = await http(A.cookie, 'GET', '/api/instance/me')
  check('a new session: signed in for thirty days, and no cookie sent again', [200, LIFE, 0], [fresh.status, await daysLeft(), fresh.setCookie.length])

  // ------------------------------------------------------------ one of Slandr's own routes
  await age()
  const own = await http(A.cookie, 'GET', '/api/instance/me')
  check('two days on, a request of the app renews the row', [200, LIFE], [own.status, await daysLeft()])
  check('…and sends the cookie again with thirty days', 1, renewal(own))
  check('the cookie holds the same session', A.cookie.match(/session_token=[^;]+/)[0], own.setCookie.find((c) => c.includes('session_token'))?.match(/session_token=[^;]+/)[0])
  const after = await http(A.cookie, 'GET', '/api/instance/me')
  check('the request after it sends none', 0, after.setCookie.length)

  // ------------------------------------------------------------ Better Auth's own route
  await age()
  const theirs = await http(A.cookie, 'GET', '/api/auth/get-session?disableCookieCache=true')
  check('asking for the session renews the row', [200, LIFE], [theirs.status, await daysLeft()])
  check('…and the cookie, once', 1, renewal(theirs))

  // ------------------------------------------------------------ answers that can't carry a cookie renew nothing
  await age()
  const socket = await connect(A)
  check('a live connection leaves the renewal to a request', 28, await daysLeft())
  socket.disconnect()
  const me = await http(A.cookie, 'GET', '/api/auth/me')
  check('so does /api/auth/me', [200, 28, 0], [me.status, await daysLeft(), me.setCookie.length])
  const next = await http(A.cookie, 'GET', '/api/servers')
  check('the next request does both halves', [200, LIFE, 1], [next.status, await daysLeft(), renewal(next)])

  // ------------------------------------------------------------ a session that ran out
  await query(`update session set expires_at = now() - interval '1 minute' where token = $1`, [token])
  const over = await http(A.cookie, 'GET', '/api/instance/me')
  check('a session past its end is signed out', 401, over.status)
  check('…and is not brought back', 0, renewal(over))
} finally {
  // The session that ran out is gone (reading one past its end deletes its row), so the account is deleted from a new one.
  await deleteAccount(await signIn(A.email))
}
await finish()
