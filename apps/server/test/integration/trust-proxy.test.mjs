// Whom the server believes a client's address from (0.10.0, S123; lib/trustProxy.ts), with the named limits on
// (RATE_LIMITS=on). TRUST_PROXY here says the server's: `true` or a list naming this machine (127.0.0.1, localhost, ::1)
// believes the suite's X-Forwarded-For; anything else doesn't. Either way X-Real-IP, and a client's own copy of the
// header Better Auth reads, are never a session's address.
// - Not believed: 30 wrong passwords for one account, each with its own made-up address, are 10 × 401 then 429; 130
//   live connections a minute, each with its own, are refused past SOCKET_CONNECTS_PER_MINUTE (120); a session's address
//   is this machine's.
// - Believed: each forwarded address counted and stored as itself, the rightmost of two (a list; `true`: the leftmost).
// - CAMPUS=on (the server with API_REQUESTS_PER_ADDRESS=12000 and SOCKET_CONNECTS_PER_MINUTE=300): 200 sign-ins and
//   200 live connections from one forwarded address, as a campus behind one address; the summary line is compared with
//   the same run against `true`.
import { createRequire } from 'node:module'
import { BASE, ORIGIN, PASSWORD, REPO, T, check, cleanupLeftovers, deleteAccount, envVar, finish, query, signUp } from './helpers.mjs'

const require = createRequire(`${REPO}/apps/server/package.json`)
const Redis = require('ioredis')
const { io } = createRequire(`${REPO}/apps/client/package.json`)('socket.io-client')
const redis = new Redis(envVar('REDIS_URL'))
const forget = async (pattern) => { const keys = await redis.keys(`*${pattern}`); if (keys.length) await redis.del(...keys) }

const TP = (envVar('TRUST_PROXY') ?? '').trim()
const ALL = TP === 'true'
const BELIEVED = ALL || TP.split(/[\s,]+/).some((e) => ['127.0.0.1', 'localhost', '::1', '127.0.0.0/8'].includes(e))
const LOOPBACK = ['127.0.0.1', '::1']
// The sign-in counts are named limits only with RATE_LIMITS on (or in production); live connections' always are
const LIMITS_ON = envVar('PRODUCTION_MODE') === 'on' || envVar('RATE_LIMITS') === 'on'
console.log(`  TRUST_PROXY here: ${TP || '(unset)'}: ${BELIEVED ? 'the suite is believed' : 'the suite is not believed'}`)

const P = 'it-trustpx'
await cleanupLeftovers(P)
const users = []
const signInAs = (email, password, headers = {}) => fetch(`${BASE}/api/auth/sign-in/email`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'Accept-Language': 'en', ...headers }, body: JSON.stringify({ email, password }) })
  .then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }))
const storedFor = async (userId) => (await query(`select ip_address from session where user_id = $1 order by created_at desc limit 1`, [userId]))[0]?.ip_address ?? null
/** One live connection with no sign-in, from `forwarded`: 'refused' (too many), 'unauthorized' (counted, let past), or what else it said. */
const knock = (forwarded) => new Promise((resolve) => {
  const s = io(BASE, { extraHeaders: { Origin: ORIGIN, ...(forwarded && { 'X-Forwarded-For': forwarded }) }, transports: ['websocket'], reconnection: false, forceNew: true, timeout: 5000 })
  const done = (v) => { s.close(); resolve(v) }
  s.on('connect', () => done('connected'))
  s.on('connect_error', (e) => done(e.message === 'Too many requests' ? 'refused' : e.message === 'Unauthorized' ? 'unauthorized' : e.message))
})
const tally = (xs) => Object.entries(xs.reduce((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {})).map(([k, n]) => `${n} ${k}`).join(', ')
const runs = (xs) => xs.reduce((out, x) => (out.length && out.at(-1)[0] === x ? (out.at(-1)[1]++, out) : [...out, [x, 1]]), []).map(([x, n]) => `${n} × ${x}`).join(', ')

try {
  await forget('limit:*')
  const A = await signUp(P, 'alma', 'Alma Account')
  users.push(A)

  // ------------------------------------------------------------ what a client says is never stored
  await forget('limit:*')
  const said = await signInAs(A.email, PASSWORD, { 'X-Real-IP': '203.0.113.53', 'x-slandr-client-ip': '203.0.113.54' })
  const kept = await storedFor(A.id)
  console.log(`  signed in with X-Real-IP 203.0.113.53 and the server's own header 203.0.113.54: ${said.status}, stored ${kept}`)
  check('X-Real-IP and a client\'s copy of the server\'s header: neither is a session\'s address (this machine\'s is)', [200, true], [said.status, LOOPBACK.includes(kept)])

  if (!BELIEVED) {
    // ------------------------------------------------------------ not believed: the made-up addresses count as one
    await forget('limit:*')
    const B = await signUp(P, 'bram', 'Bram Account')
    users.push(B)
    await forget('limit:*')
    const forged = []
    for (let i = 0; i < 30; i++) forged.push((await signInAs(B.email, `wrong-${i}`, { 'X-Forwarded-For': `198.51.${100 + Math.floor(i / 250)}.${(i % 250) + 1}`, 'X-Real-IP': `203.0.113.${i + 1}` })).status)
    console.log(`  30 wrong passwords for one account, each from its own made-up address: ${runs(forged)}`)
    if (LIMITS_ON) check('30 wrong passwords, each with its own X-Forwarded-For and X-Real-IP: 10 × 401, then refused (429)', [...Array(10).fill(401), ...Array(20).fill(429)], forged)
    else console.log('  SKIP  the sign-in counts: RATE_LIMITS isn\'t on here')
    await forget('limit:*')
    const at = await signInAs(B.email, PASSWORD, { 'X-Forwarded-For': '203.0.113.55' })
    const stored = await storedFor(B.id)
    check('a sign-in with X-Forwarded-For 203.0.113.55: stored as this machine\'s address', [200, true], [at.status, LOOPBACK.includes(stored)])

    await forget('limit:socketConnect:*')
    const knocks = []
    for (let i = 0; i < 130; i++) knocks.push(await knock(`198.51.100.${i + 1}`))
    console.log(`  130 live connections, each from its own made-up address: ${tally(knocks)}; the first refused is the ${knocks.indexOf('refused') + 1}th`)
    check('130 live connections, each with its own X-Forwarded-For: refused past 120', [120, 10], [knocks.filter((k) => k === 'unauthorized').length, knocks.filter((k) => k === 'refused').length])
    await forget('limit:socketConnect:*')
  } else {
    // ------------------------------------------------------------ believed: each address its own
    await forget('limit:*')
    const C = await signUp(P, 'cleo', 'Cleo Account')
    users.push(C)
    await forget('limit:*')
    const honest = []
    for (let i = 0; i < 30; i++) honest.push((await signInAs(C.email, `wrong-${i}`, { 'X-Forwarded-For': `198.51.100.${i + 1}` })).status)
    console.log(`  30 wrong passwords for one account, from 30 forwarded addresses: ${runs(honest)}`)
    check('30 wrong passwords from 30 forwarded addresses: none refused for its address (30 × 401, under the email\'s 50)', Array(30).fill(401), honest)
    const storedAs = []
    for (const a of ['203.0.113.61', '203.0.113.62', '2001:db8::63']) {
      await signInAs(C.email, PASSWORD, { 'X-Forwarded-For': a })
      storedAs.push(await storedFor(C.id))
    }
    // (Better Auth keeps an IPv6 address by its /64, written out in full)
    check('each forwarded address stored as itself (IPv6 by its /64)', ['203.0.113.61', '203.0.113.62', '2001:0db8:0000:0000:0000:0000:0000:0000'], storedAs)
    await signInAs(C.email, PASSWORD, { 'X-Forwarded-For': '198.51.100.1, 198.51.100.2' })
    check(`X-Forwarded-For 198.51.100.1, 198.51.100.2: the ${ALL ? 'leftmost (TRUST_PROXY=true)' : 'rightmost, what the proxy saw'}`, ALL ? '198.51.100.1' : '198.51.100.2', await storedFor(C.id))

    await forget('limit:socketConnect:*')
    const knocks = []
    for (let i = 0; i < 130; i++) knocks.push(await knock(`198.51.100.${i + 1}`))
    console.log(`  130 live connections from 130 forwarded addresses: ${tally(knocks)}`)
    check('130 live connections from 130 forwarded addresses: none refused', 0, knocks.filter((k) => k === 'refused').length)
    await forget('limit:socketConnect:*')

    if (envVar('CAMPUS') === 'on') {
      // ------------------------------------------------------------ a campus behind one address
      await forget('limit:*')
      const campus = []
      for (let i = 0; i < 201; i++) campus.push((await signInAs(`${P}-nobody-${Math.floor(i / 8)}-${T}@test.local`, `wrong-${i}`, { 'X-Forwarded-For': '203.0.113.200' })).status)
      await forget('limit:socketConnect:*')
      const sockets = []
      for (let i = 0; i < 200; i++) sockets.push(await knock('203.0.113.200'))
      console.log(`  campus: 201 sign-ins from one forwarded address: ${runs(campus)}; 200 live connections from it: ${tally(sockets)}`)
      check('a campus behind one forwarded address (API_REQUESTS_PER_ADDRESS=12000): 200 sign-ins answered, the 201st refused', [...Array(200).fill(401), 429], campus)
      check('…and 200 live connections from it (SOCKET_CONNECTS_PER_MINUTE=300): none refused', 0, sockets.filter((k) => k === 'refused').length)
      await forget('limit:*')
    }
  }
} finally {
  for (const u of users) await deleteAccount(u).catch(() => {})
  await forget('limit:*')
  redis.disconnect()
}
await finish()
