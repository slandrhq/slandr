// 0.10.0 (S62): another site under the same domain can set a cookie for the whole domain with the sign-in cookie's name;
// the browser then sends both, and Better Auth read one of them, so the person could be answered as the other site's
// account. A request or a socket handshake carrying a sign-in cookie twice is refused (400 DUPLICATE_SESSION_COOKIE),
// whichever comes first; one alone, and a bot's token, work as before.
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, signIn, deleteAccount, http, sleep, envVar, PASSWORD, BASE, ORIGIN, REPO } from './helpers.mjs'

const { io } = createRequire(`${REPO}/apps/client/package.json`)('socket.io-client')
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const HTTPS = envVar('BETTER_AUTH_URL')?.startsWith('https://')
const P = 'it-sc'
await cleanupLeftovers(P)
const users = []
const sockets = []
/** The sign-in cookie's name and value from a cookie header (whatever its prefix on this instance). */
const sessionCookie = (cookie) => cookie.split('; ').find((c) => c.split('=')[0].endsWith('better-auth.session_token'))
const handshake = (cookie) => new Promise((resolve) => {
  const s = io(BASE, { transports: ['websocket'], reconnection: false, forceNew: true, timeout: 6000, extraHeaders: { Cookie: cookie, Origin: ORIGIN } })
  sockets.push(s)
  s.on('connect', () => resolve('connected'))
  s.on('connect_error', (e) => resolve(`refused: ${e.message}`))
})

try {
  const victim = await signUp(P, 'victim', 'Sc Victim'), attacker = await signUp(P, 'attacker', 'Sc Attacker')
  users.push(victim, attacker)
  const V = sessionCookie(victim.cookie), X = sessionCookie(attacker.cookie)
  check('the sign-in cookie is better-auth.session_token (with __Host- in front on https)', true, /^(__Host-)?better-auth.session_token=/.test(V))

  for (const [label, cookie] of [['the victim\'s first, the other site\'s after', `${V}; ${X}`], ['the other site\'s first', `${X}; ${V}`]]) {
    const who = (r) => r.json?.user?.id === victim.id ? 'victim' : r.json?.user?.id === attacker.id ? 'attacker' : `${r.status}${r.json?.code ? ` ${r.json.code}` : ''}`
    const sessions = await Promise.all(Array.from({ length: 20 }, () => http(cookie, 'GET', '/api/auth/get-session')))
    const me = await Promise.all(Array.from({ length: 20 }, () => http(cookie, 'GET', '/api/users/me')))
    const made = await Promise.all(Array.from({ length: 20 }, (_, i) => http(cookie, 'POST', '/api/servers', { name: `Sc ${label.slice(0, 10)} ${i}` })))
    const meWho = (r) => r.json?.user?.id === victim.id || r.json?.id === victim.id ? 'victim' : r.json?.user?.id === attacker.id || r.json?.id === attacker.id ? 'attacker' : `${r.status}${r.json?.code ? ` ${r.json.code}` : ''}`
    const madeWho = (r) => r.status === 201 ? (r.json?.server?.ownerId === victim.id ? 'victim' : r.json?.server?.ownerId === attacker.id ? 'attacker' : '201') : `${r.status}${r.json?.code ? ` ${r.json.code}` : ''}`
    const count = (xs) => xs.reduce((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {})
    console.log(`  ${label}: get-session ${JSON.stringify(count(sessions.map(who)))}, /api/users/me ${JSON.stringify(count(me.map(meWho)))}, POST /api/servers ${JSON.stringify(count(made.map(madeWho)))}`)
    const refused = (r) => r.status === 400 && r.json?.code === 'DUPLICATE_SESSION_COOKIE'
    check(`${label}: get-session, 20 at once: all refused`, 20, sessions.filter(refused).length)
    check(`${label}: /api/users/me: all refused`, 20, me.filter(refused).length)
    check(`${label}: POST /api/servers: all refused, nothing made`, 20, made.filter(refused).length)
    const shakes = await Promise.all(Array.from({ length: 20 }, () => handshake(cookie)))
    console.log(`  ${label}: 20 handshakes: ${JSON.stringify(count(shakes))}`)
    check(`${label}: 20 handshakes: none connects`, 0, shakes.filter((s) => s === 'connected').length)
  }
  const refused = await http(`${V}; ${X}`, 'GET', '/api/users/me')
  check('the refusal says what happened and what to do', 'Your browser sent this site’s sign-in cookie twice, so neither was used. Another site under the same domain may have set one. This site has cleared them: sign in again.', refused.json?.message)
  // (fix round 1) …and expires every copy it can: host-only and for each domain above, at each path the request's could be
  const name = V.split('=')[0]
  const expired = refused.setCookie.filter((c) => c.startsWith(`${name}=;`) && /max-age=0/i.test(c))
  console.log(`  the refusal expires ${expired.length} copies of ${name}: paths ${[...new Set(expired.map((c) => /Path=([^;]+)/.exec(c)?.[1]))].join(' ')}`)
  // (a __Host- cookie can only be at Path=/, with no Domain)
  // (and at /socket.io, 0.10.0 K1: a copy there goes only with the live connection's requests)
  check('…the refusal expires the cookie at each path the request could carry and the live connection\'s (/, /api, /api/users, /api/users/me, /socket.io; a __Host- one at / alone)', name.startsWith('__Host-') ? ['/'] : ['/', '/api', '/api/users', '/api/users/me', '/socket.io'],
    [...new Set(expired.map((c) => /Path=([^;]+)/.exec(c)?.[1]))])
  // The live connection's refusal (0.10.0, K1): its own words, which the app turns into the page that says so, and the
  // polling handshake a browser starts with expires every copy, the one at /socket.io too
  check('a handshake with the cookie twice is refused as "Duplicate session cookie" (the app reads it)', 'refused: Duplicate session cookie', await handshake(`${V}; ${X}`))
  const polled = await fetch(`${BASE}/socket.io/?EIO=4&transport=polling`, { headers: { Cookie: `${V}; ${X}`, Origin: ORIGIN } })
  const polledPaths = [...new Set(polled.headers.getSetCookie().filter((c) => c.startsWith(`${name}=;`) && /max-age=0/i.test(c)).map((c) => /Path=([^;]+)/.exec(c)?.[1]))]
  check('…its polling handshake expires the copies, at /socket.io too (a __Host- one at / alone)', name.startsWith('__Host-') ? ['/'] : ['/', '/socket.io'], polledPaths)
  if (!name.startsWith('__Host-')) {
    const plain = await http(sessionCookie((await signIn(attacker.email)).cookie), 'POST', '/api/auth/sign-out', {})
    check('a sign-out with one cookie also expires a copy at /socket.io (http)', true, plain.setCookie.some((c) => c.startsWith(`${name}=;`) && /Path=\/socket\.io;/.test(c) && /max-age=0/i.test(c)))
  }
  const out = await http(`${V}; ${X}`, 'POST', '/api/auth/sign-out', {})
  check('signing out with the cookie twice goes through, and clears them', [200, true], [out.status, out.setCookie.some((c) => c.startsWith(`${name}=;`) && /max-age=0/i.test(c))])
  victim.cookie = (await signIn(victim.email)).cookie
  const V2 = sessionCookie(victim.cookie)
  // (fix round 1) Only the names this server reads count: another site's cookies under any other name are never read
  const other = V2.startsWith('__Host-') || V2.startsWith('__Secure-') ? 'better-auth.session_token' : '__Secure-better-auth.session_token'
  check(`a name this server doesn't read, twice beside the person's (${other}): answered as the person`, [200, victim.id],
    await http(`${other}=a; ${victim.cookie}; ${other}=b`, 'GET', '/api/users/me').then((r) => [r.status, r.json?.user?.id]))
  check('the same cookie twice (one value) is refused too', 400, (await http(`${V2}; ${V2}`, 'GET', '/api/users/me')).status)

  // Honest use: one cookie, a hundred requests and a socket
  const one = await Promise.all(Array.from({ length: 100 }, () => http(victim.cookie, 'GET', '/api/users/me')))
  check('one sign-in cookie: 100 requests answered as the person', 100, one.filter((r) => r.status === 200).length)
  check('…and the socket connects', 'connected', await handshake(victim.cookie))
  check('other cookies beside it, even twice, are left alone', 200, (await http(`theme=dark; ${victim.cookie}; theme=light`, 'GET', '/api/users/me')).status)

  // ------------------------------------------------------------ a sign-out tried again (0.10.0 K8, T2)
  // The app tries a sign-out again when a try had no answer (apps/client/src/lib/signOut.ts): that try may have ended
  // the session and lost its answer on the way back, so the next one carries the same cookie with its session gone.
  // What the server says to it is what the app counts as done. Pinned here, so a Better Auth upgrade that answers it
  // otherwise fails CI (the app would then call a sign-out that worked unreached).
  {
    const k = (await signIn(victim.email)).cookie
    const cleared = (r) => r.setCookie.some((c) => /better-auth\.session_token=;/.test(c) && /max-age=0/i.test(c))
    const first = await http(k, 'POST', '/api/auth/sign-out', {})
    const again = await http(k, 'POST', '/api/auth/sign-out', {})
    check('a sign-out: 200 { success: true }, the cookie cleared', [200, true, true], [first.status, first.json?.success, cleared(first)])
    check('the same cookie again, its session gone (a try whose answer was lost): 200 { success: true }, the cookie cleared again', [200, true, true], [again.status, again.json?.success, cleared(again)])
    check('…a sign-out with no cookie at all: 200', 200, (await http(null, 'POST', '/api/auth/sign-out', {})).status)
    check('…and that session stays ended', 401, (await http(k, 'GET', '/api/users/me')).status)
  }

  // ------------------------------------------------------------ an https instance: __Host- cookies (0.10.0, S62)
  // Run with the API's BETTER_AUTH_URL (and CLIENT_URL) on https; requests still go to its own port directly.
  if (envVar('BETTER_AUTH_URL')?.startsWith('https://')) {
    const signedIn = await http(null, 'POST', '/api/auth/sign-in/email', { email: victim.email, password: PASSWORD })
    const set = signedIn.setCookie.find((c) => c.split('=')[0].endsWith('better-auth.session_token')) ?? ''
    const attrs = set.split(';').slice(1).map((a) => a.trim().split('=')[0].toLowerCase())
    console.log(`  https: the sign-in's Set-Cookie: ${set.split('=')[0]}=…; ${set.split(';').slice(1).map((a) => a.trim()).join('; ')}`)
    check('https: the session cookie is __Host-better-auth.session_token', '__Host-better-auth.session_token', set.split('=')[0])
    check('…Path=/, Secure, HttpOnly, SameSite=Lax, and no Domain', [true, true, true, true, false],
      [/;\s*Path=\/(;|$)/i.test(set), attrs.includes('secure'), attrs.includes('httponly'), /;\s*SameSite=Lax/i.test(set), attrs.includes('domain')])
    const mine = signedIn.setCookie.map((c) => c.split(';')[0]).join('; ')
    const token = (c) => c.split('; ').find((x) => x.split('=')[0].endsWith('better-auth.session_token')).split('=').slice(1).join('=')
    const theirs = token(attacker.cookie)
    const tossed = `__Secure-better-auth.session_token=${theirs}; better-auth.session_token=${theirs}`
    const asWho = async (cookie) => { const r = await http(cookie, 'GET', '/api/users/me'); return r.json?.user?.id === victim.id ? 'victim' : r.json?.user?.id === attacker.id ? 'attacker' : String(r.status) }
    check('…a request with it and tossed __Secure- and plain ones is answered as the person', 'victim', await asWho(`${tossed}; ${mine}`))
    check('…the tossed ones in front make no difference', 'victim', await asWho(`${mine}; ${tossed}`))
    check('…the tossed ones alone are signed out, not the other account', '401', await asWho(tossed))
    const out = await http(mine, 'POST', '/api/auth/sign-out', {})
    check('…signing out clears the __Host- cookie', true, out.setCookie.some((c) => c.startsWith('__Host-better-auth.session_token=') && /max-age=0/i.test(c)))
  } else console.log('SKIP  https: __Host- cookies (BETTER_AUTH_URL isn’t https here)')

  // ------------------------------------------------------------ the provider sign-in waiting (0.10.0 K6, H1)
  // A provider sign-in that couldn't finish waits behind a cookie (lib/pendingSignIn.ts), and the next page says
  // "Signed in to <provider> as <name>". Another site under the same parent domain can set a cookie of that name for the
  // whole domain, holding its own waiting sign-in's id: on https the cookie is __Host-slandr_pending, and only that name
  // is read, so the tossed one is ignored. Stand-ins written straight to Redis (sign-in-providers makes real ones).
  const redis = new Redis(envVar('REDIS_URL'))
  try {
    const pending = (name) => ({ provider: { id: 'mockid', kind: 'oidc', name: 'Mockid' }, reason: 'new', login: name, name, email: `${name}@test.local`, emailVerified: true, inviteCode: null })
    const theirs = `it-sc-attacker-${Date.now()}`
    const mineId = `it-sc-victim-${Date.now()}`
    await redis.set(`signin:pending:${theirs}`, JSON.stringify(pending('Mallory Tosser')), 'EX', 120)
    await redis.set(`signin:pending:${mineId}`, JSON.stringify(pending('Vic Own')), 'EX', 120)
    const who = async (cookie) => { const r = await http(cookie, 'GET', '/api/sign-in/pending'); return r.status === 200 ? r.json.pending.name : String(r.status) }
    if (HTTPS) {
      // 20 people's browsers at once, each sent the tossed cookie (Domain=<parent>; Path=/api)
      const tossed = `slandr_pending=${theirs}`
      check('https: 20 requests at once carrying another site’s slandr_pending see no waiting sign-in (404), not its account',
        Array(20).fill('404'), await Promise.all(Array.from({ length: 20 }, () => who(tossed))))
      check('…their own __Host-slandr_pending is read, the tossed one beside it (either order) ignored', ['Vic Own', 'Vic Own'],
        [await who(`${tossed}; __Host-slandr_pending=${mineId}`), await who(`__Host-slandr_pending=${mineId}; ${tossed}`)])
      const cancel = await http(`__Host-slandr_pending=${mineId}`, 'DELETE', '/api/sign-in/pending')
      const cleared = cancel.setCookie.find((c) => c.startsWith('__Host-slandr_pending=')) ?? ''
      check('…Cancel clears it: __Host-slandr_pending expired at Path=/, Secure', [204, true, true, true],
        [cancel.status, /max-age=0|expires=thu, 01 jan 1970/i.test(cleared), /;\s*Path=\/(;|$)/i.test(cleared), /;\s*Secure/i.test(cleared)])
      check('…and it’s gone', '404', await who(`__Host-slandr_pending=${mineId}`))
    } else {
      check('http: the waiting sign-in is read from slandr_pending, as before', 'Vic Own', await who(`slandr_pending=${mineId}`))
      check('…and nobody else sees one', '404', await who(null))
    }
  } finally {
    redis.disconnect()
  }
} finally {
  for (const s of sockets) s.close()
  await sleep(200)
  for (const u of users) {
    const mine = await http(u.cookie, 'GET', '/api/servers')
    for (const s of mine.json?.servers ?? []) if (s.ownerId === u.id) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
}
await finish()
