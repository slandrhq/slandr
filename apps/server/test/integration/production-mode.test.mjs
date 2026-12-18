// 0.10.0, K1c (D6, D7): a server in production (NODE_ENV production, or unset) with RATE_LIMITS=off and every test hook
// set on, as someone might copy them from CI into deploy/.env. The test hooks stay off: their routes answer 404 and
// their keys in Redis are ignored (the server names the flags it ignored, once, at start: the CI step and the lane check
// the log). Every named limit stays on whatever RATE_LIMITS says (vanityCheck, setupCode, createServer here); only the
// API's ceilings are lifted (700 signed-out requests in a minute, none refused). The sign-up check's challenge route keeps
// its limit too, and its test hook's easy challenges are never given (0.10.0, K4).
// Runs only against such a server (PRODUCTION_MODE=on): CI's production-mode step, or a lane's second API.
import { createRequire } from 'node:module'
import crypto from 'node:crypto'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, envVar, BASE, ORIGIN, REPO } from './helpers.mjs'

if (process.env.PRODUCTION_MODE !== 'on') {
  console.log('  SKIP  not a production-mode server (PRODUCTION_MODE=on: NODE_ENV production or unset, RATE_LIMITS=off, every test hook on)')
  await finish()
}
const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const P = 'it-prod'
await cleanupLeftovers(P)
const users = []
let serverIds = []
let checkWas = null
try {
  const C = await signUp(P, 'cleo', 'Cleo Creator'), U = await signUp(P, 'uma', 'Uma Owner')
  users.push(C, U)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])

  // ------------------------------------------------------------ the test hooks: never on in production
  const routes = await http(null, 'GET', '/api/test/routes')
  const failing = await http(C.cookie, 'GET', '/api/instance/host/test-error')
  const earned = await http(C.cookie, 'POST', '/api/instance/hosting/test/earned-check')
  console.log(`  the test routes: /api/test/routes ${routes.status}, test-error ${failing.status}, earned-check ${earned.status}`)
  check('ROUTES, HEALTH and HOSTING_TEST_ENDPOINTS set on: their routes answer 404', [404, 404, 404], [routes.status, failing.status, earned.status])
  // STORAGE_TEST_ENDPOINTS: the next write is made to run out of room (507) when the hook is on; here it's ignored
  const made = (await http(U.cookie, 'POST', '/api/servers', { name: 'Production mode' })).json
  serverIds.push(made.server.id)
  await redis.set('slandr:test:storage-enospc', '1', 'EX', 60)
  const pic = new FormData()
  pic.append('file', new Blob([await sharp({ create: { width: 20, height: 20, channels: 3, background: '#2f6f5e' } }).png().toBuffer()], { type: 'image/png' }), 'pic.png')
  const upload = await fetch(`${BASE}/api/attachments?channelId=${made.defaultChannelId}`, { method: 'POST', body: pic, headers: { cookie: U.cookie, origin: ORIGIN } })
  const left = await redis.get('slandr:test:storage-enospc')
  await redis.del('slandr:test:storage-enospc')
  console.log(`  an upload with slandr:test:storage-enospc set: ${upload.status} (the key ${left ? 'left as it was' : 'taken'})`)
  check('…STORAGE_TEST_ENDPOINTS set on: slandr:test:storage-enospc ignored, the upload taken (not 507), the key never read', [true, '1'], [upload.status >= 200 && upload.status < 300, left])

  // ------------------------------------------------------------ Better Auth in production too (fix round 1)
  // It reads NODE_ENV itself as it loads: with it unset it showed its development page for an error (200, HTML)
  const authError = await fetch(`${BASE}/api/auth/error?error=state_mismatch`, { redirect: 'manual' })
  console.log(`  /api/auth/error?error=state_mismatch: ${authError.status} ${authError.headers.get('content-type') ?? ''} ${authError.headers.get('location') ?? ''}`)
  check('Better Auth answers an error as in production: a redirect, not its development page', [true, false], [authError.status >= 300 && authError.status < 400, /text\/html/.test(authError.headers.get('content-type') ?? '') && authError.status === 200])

  // ------------------------------------------------------------ RATE_LIMITS=off: named limits stay on
  const vanity = []
  for (let i = 0; i < 61; i++) vanity.push((await http(U.cookie, 'GET', `/api/servers/${made.server.id}/invites/vanity/check?word=word${i}`)).status)
  const setup = []
  for (let i = 0; i < 11; i++) setup.push((await http(null, 'POST', '/api/instance/setup-code', { code: `wrong-${i}` })).status)
  const create = []
  for (let i = 0; i < 10; i++) { const r = await http(U.cookie, 'POST', '/api/servers', { name: `Many ${i}` }); create.push(r.status); if (r.json?.server?.id) serverIds.push(r.json.server.id) }
  console.log(`  named limits: vanityCheck ${vanity.filter((s) => s === 429).length} of 61 refused (the first at ${vanity.indexOf(429) + 1}), setupCode ${setup.filter((s) => s === 429).length} of 11 (at ${setup.indexOf(429) + 1}), createServer ${create.filter((s) => s === 429).length} of 10 more (at ${create.indexOf(429) + 2})`)
  check('…vanityCheck: the 61st in a minute refused (429)', [429, 60], [vanity[60], vanity.indexOf(429)])
  check('…setupCode: the 11th try refused (429)', [429, 10], [setup[10], setup.indexOf(429)])
  check('…createServer: the 11th in an hour refused (429)', [429, 9], [create[9], create.indexOf(429)])

  // ------------------------------------------------------------ encryption is turned off (1.0.0, no-e2ee S1)
  // 0.10.0 E2-5 counted proofs of the backup key and fetches of its copy here; with encryption off those routes keep their
  // guards and answer 409 E2EE_OFF in every mode, so there's nothing left to count or to compare
  {
    const b64 = (n) => crypto.randomBytes(n).toString('base64')
    const asks = []
    for (let i = 0; i < 11; i++) asks.push(await http(U.cookie, 'PUT', '/api/e2ee/backup/list', { deviceId: crypto.randomUUID(), version: 1, list: b64(80), listOf: null, proof: b64(32) }))
    for (let i = 0; i < 21; i++) asks.push(await http(U.cookie, 'GET', '/api/e2ee/backup'))
    console.log(`  encryption off: ${asks.filter((a) => a.status === 409 && a.json?.code === 'E2EE_OFF').length} of ${asks.length} answered 409 E2EE_OFF`)
    check('…e2ee: the backup’s proofs and reads answer 409 E2EE_OFF in production too (32 asks)', [32, 0],
      [asks.filter((a) => a.status === 409 && a.json?.code === 'E2EE_OFF').length, asks.filter((a) => a.status >= 200 && a.status < 300).length])
  }

  // ------------------------------------------------------------ the sign-up check's challenges (0.10.0, K4)
  // Built in, briefly: its route's limit (300 a minute per address) holds with RATE_LIMITS=off, and SIGN_UP_CHECK_TEST_ENDPOINTS
  // set on leaves the challenges as they are (the real range and life, never the suites' easy ones)
  checkWas = (await query(`select sign_up_check from instance_settings where id = 1`))[0].sign_up_check
  await query(`update instance_settings set sign_up_check = 'altcha' where id = 1`)
  await redis.set('slandr:test:sign-up-check', JSON.stringify({ range: 5, seconds: 2 }), 'EX', 60)
  const asked = []
  for (let i = 0; i < 301; i++) {
    const r = await fetch(`${BASE}/api/sign-up-check/challenge?for=sign-up`, { headers: { 'X-Forwarded-For': '198.51.100.7' } })
    asked.push({ status: r.status, range: r.status === 200 ? (await r.json()).maxnumber : null })
  }
  await redis.del('slandr:test:sign-up-check')
  await query(`update instance_settings set sign_up_check = $1 where id = 1`, [checkWas])
  checkWas = null
  const statuses301 = asked.map((a) => a.status)
  console.log(`  301 challenges from one address: ${statuses301.filter((s) => s === 429).length} refused (the first at ${statuses301.indexOf(429) + 1}); the range given ${asked[0].range}`)
  check('…SIGN_UP_CHECK_TEST_ENDPOINTS set on: slandr:test:sign-up-check ignored, the real range given', 200000, asked[0].range)
  check('…the sign-up check’s challenges: the 301st in a minute from one address refused (429)', [300, 429], [statuses301.indexOf(429), statuses301[300]])

  // ------------------------------------------------------------ RATE_LIMITS=off: the API's ceilings lifted
  const statuses = await Promise.all(Array.from({ length: 700 }, () => fetch(`${BASE}/api/instance`).then((r) => r.status, () => 0)))
  console.log(`  700 signed-out requests at once: ${statuses.filter((s) => s === 429).length} refused`)
  check('…the API ceiling lifted: 700 signed-out requests from one address in a minute, none refused', 0, statuses.filter((s) => s === 429).length)
} finally {
  await redis.del('slandr:test:storage-enospc')
  await redis.del('slandr:test:sign-up-check')
  if (checkWas) await query(`update instance_settings set sign_up_check = $1 where id = 1`, [checkWas])
  const keys = await redis.keys('limit:*')
  if (keys.length) await redis.del(...keys)
  redis.disconnect()
  for (const u of users) {
    for (const id of serverIds) await http(u.cookie, 'DELETE', `/api/servers/${id}`).catch(() => {})
    await query(`update "user" set role = 'member' where id = $1`, [u.id])
    await deleteAccount(u)
  }
}
await finish()
