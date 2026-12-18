// 0.10.0, K4: the sign-up check (lib/signUpCheck.ts, Instance admin → Access). Built in, it is a proof of work: a
// challenge from GET /api/sign-up-check/challenge, solved, sent in the X-Slandr-Check header with an email sign-up (with
// an invite or without) or a forgotten-password request, checked before anything is read, hashed, claimed or written,
// and spent once. Signing in, first-run setup, a provider's sign-up, bots, webhooks and demo accounts never ask it. The
// confirmation link is asked for signed in only, to your own address (W1 N2), whatever the setting.
// The challenges here are made easy (SIGN_UP_CHECK_TEST_ENDPOINTS: slandr:test:sign-up-check), except where the real
// difficulty is measured. The limits at the end need named limits on (RATE_LIMITS=on or PRODUCTION_MODE=on) and
// TRUST_PROXY=true on the server, to count addresses of their own (X-Forwarded-For); otherwise they're skipped.
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import {
  check, finish, cleanupLeftovers, signUp, signIn, deleteAccount, http, query, setRank, sleep, connect, fixtureInvite, deleteInvite,
  takeOverEmail, restoreEmail, emailOn, inbox, waitForMail, clearResetLimits, checkChallenge, solveCheck, checkAnswer, cookieOf, joinByInvite,
  envVar, CHECK_HEADER, BASE, ORIGIN, PASSWORD, REPO, T } from './helpers.mjs'

const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const TEST_KEY = 'slandr:test:sign-up-check'
const easy = (shape = {}) => redis.set(TEST_KEY, JSON.stringify({ range: 2000, ...shape }), 'EX', 600)
const P = 'it-check'
await cleanupLeftovers(P)
const RUN = process.env.RUN_TAG ? `${process.env.RUN_TAG}-` : ''
const email = (tag) => `${P}-${RUN}${tag}-${T}@test.local`
const accounts = async (tag) => Number((await query(`select count(*) from "user" where email = $1`, [email(tag)]))[0].count)
const made = [] // accounts made here outside signUp(), deleted at the end
const keep = (res, tag) => { if (res.status === 200 && res.json?.user?.id) made.push({ id: res.json.user.id, email: email(tag), cookie: cookieOf(res) }); return res }
const register = async (tag, extra = {}, headers = {}) => keep(await http(null, 'POST', '/api/auth/sign-up/email', { email: email(tag), password: PASSWORD, name: `Check ${tag}`, acceptAbout: true, ...extra }, headers), tag)
const answer = (purpose = 'sign-up') => checkAnswer(purpose)
const refused = (res) => res.status === 400 && res.json?.code === 'SIGN_UP_CHECK'
// The refusal's words (k4c): no answer at all is an older page or app; a wrong, spent or expired one the same as before
const OLD_PAGE = "This page is older than the server, so it can’t do the sign-up check. Close it and open it again (or choose Reload on the update notice); in the desktop app, choose Quit Slandr on its tray icon and open it again to update. Then try again."
const TRY_AGAIN = "The check that you're a person didn't come through. Try again."
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
// A server in production (CI's production-mode step): the test hooks are off, so every challenge is the real one, and
// every named limit is on
const PRODUCTION = process.env.PRODUCTION_MODE === 'on'
const LIMITS_ON = PRODUCTION || envVar('RATE_LIMITS') === 'on'
const forget = async (pattern) => { const keys = await redis.keys(pattern); if (keys.length) await redis.del(...keys) }
// (with named limits on, what other suites left counted for this machine's address isn't this suite's)
if (LIMITS_ON) await forget('limit:*')
const users = []
const fixtures = []
const [original] = await query(`select open_registration, sign_up_check, server_invites_create_accounts, server_invite_sign_ups, public_servers, server_group_invites from instance_settings where id = 1`)
let savedEmail = null
let socket = null
try {
  const A = await signUp(P, 'admin', 'Ada Admin'), U = await signUp(P, 'uma', 'Uma User', { host: false }), O = await signUp(P, 'owner', 'Ola Owner')
  users.push(A, U, O)
  await setRank(A.id, 'admin')
  await query(`update instance_settings set open_registration = false, sign_up_check = 'off' where id = 1`)
  await easy()

  // ------------------------------------------------------------ off (every instance after the update)
  const info0 = (await http(null, 'GET', '/api/instance')).json.instance
  check('off: the instance says so, with no site key', { kind: 'off', siteKey: null }, info0.signUpCheck)
  check('off: no challenge to ask for (404)', 404, (await fetch(`${BASE}/api/sign-up-check/challenge?for=sign-up`)).status)
  await query(`update instance_settings set open_registration = true where id = 1`)
  check('off: open registration signs up with no answer, as before', 200, (await register('offopen')).status)
  await query(`update instance_settings set open_registration = false where id = 1`)

  // ------------------------------------------------------------ the setting
  socket = await connect(U)
  const heard = []
  socket.on('instance:updated', (e) => heard.push(e?.instance?.signUpCheck?.kind))
  check('someone without Manage access can’t turn it on (403)', 403, (await http(U.cookie, 'PATCH', '/api/instance', { signUpCheck: 'altcha' })).status)
  check('an outside provider isn’t one PATCH takes (400)', 400, (await http(A.cookie, 'PATCH', '/api/instance', { signUpCheck: 'turnstile' })).status)
  const on = await http(A.cookie, 'PATCH', '/api/instance', { signUpCheck: 'altcha' })
  check('an Admin turns Built in on', [200, { kind: 'altcha', siteKey: null }], [on.status, on.json?.instance?.signUpCheck])
  await sleep(300)
  check('…open tabs hear it', true, heard.includes('altcha'))
  const audited = await query(`select details from audit_log where action = 'instance.settings' and actor_id = $1`, [A.id])
  check('…and it is in the audit log', true, audited.some((a) => a.details?.signUpCheck === 'altcha'))
  check('the public answer says Built in', { kind: 'altcha', siteKey: null }, (await http(null, 'GET', '/api/instance')).json.instance.signUpCheck)

  // ------------------------------------------------------------ the challenge
  const bad = await fetch(`${BASE}/api/sign-up-check/challenge?for=sign-in`)
  check('a challenge only for sign-up or reset (400)', 400, bad.status)
  const res = await fetch(`${BASE}/api/sign-up-check/challenge?for=sign-up`)
  const c = await res.json()
  check('a challenge: what the app solves, never cached', [200, ['algorithm', 'challenge', 'maxnumber', 'salt', 'signature'], 'SHA-256', 'no-store'],
    [res.status, Object.keys(c).sort(), c.algorithm, res.headers.get('cache-control')])
  check('…its purpose and end are in its salt', [true, true], [/[?&]for=sign-up(&|$)/.test(c.salt), /[?&]expires=\d+/.test(c.salt)])

  // ------------------------------------------------------------ attacks on open registration
  await query(`update instance_settings set open_registration = true where id = 1`)
  // (1) no answer: refused before the body, scrypt or the database
  const none = await register('none')
  // (no answer at all is a page or an app older than the check, k4c: the same code, words saying to reload or update)
  check('no answer: 400 SIGN_UP_CHECK, in words saying the page is older than the server', [400, 'SIGN_UP_CHECK', OLD_PAGE], [none.status, none.json?.code, none.json?.message])
  check('…an empty answer the same', [400, OLD_PAGE], await register('emptyanswer', {}, { [CHECK_HEADER]: '' }).then((r) => [r.status, r.json?.message]))
  check('…no account made', 0, await accounts('none'))
  const quick = [], hashed = []
  for (let i = 0; i < 9; i++) {
    let t0 = performance.now()
    await register(`time${i}`)
    quick.push(performance.now() - t0)
    t0 = performance.now()
    await http(null, 'POST', '/api/auth/sign-in/email', { email: U.email, password: 'not-the-password' })
    hashed.push(performance.now() - t0)
  }
  console.log(`  a sign-up with no answer: median ${median(quick).toFixed(1)} ms; a wrong password at sign-in (scrypt): ${median(hashed).toFixed(1)} ms`)
  check('…refused before any password is hashed (median under half of a wrong password’s)', true, median(quick) < median(hashed) / 2)
  // (2) answers that aren't
  const wrongNumber = async () => {
    const ch = await checkChallenge('sign-up')
    const p = JSON.parse(Buffer.from(solveCheck(ch), 'base64').toString())
    return Buffer.from(JSON.stringify({ ...p, number: p.number + 1 })).toString('base64')
  }
  const forged = async () => {
    const ch = await checkChallenge('sign-up')
    const p = JSON.parse(Buffer.from(solveCheck(ch), 'base64').toString())
    return Buffer.from(JSON.stringify({ ...p, signature: 'ab'.repeat(32) })).toString('base64')
  }
  const sha1 = async () => {
    const ch = await checkChallenge('sign-up')
    const p = JSON.parse(Buffer.from(solveCheck(ch), 'base64').toString())
    return Buffer.from(JSON.stringify({ ...p, algorithm: 'SHA-1' })).toString('base64')
  }
  check('a wrong number: refused', true, refused(await register('wrongnum', {}, { [CHECK_HEADER]: await wrongNumber() })))
  check('…in the words for an answer that didn’t come through (not the old page’s)', TRY_AGAIN, (await register('wrongwords', {}, { [CHECK_HEADER]: await wrongNumber() })).json?.message)
  check('a made-up signature: refused', true, refused(await register('forged', {}, { [CHECK_HEADER]: await forged() })))
  check('another algorithm named: refused', true, refused(await register('sha1', {}, { [CHECK_HEADER]: await sha1() })))
  check('not an answer at all: refused', true, refused(await register('junk', {}, { [CHECK_HEADER]: 'not-base64-json' })))
  check('an answer to a reset challenge used for a sign-up: refused', true, refused(await register('reset4signup', {}, await answer('reset'))))
  const tried = ['wrongnum', 'forged', 'sha1', 'junk', 'reset4signup']
  if (PRODUCTION) console.log('  SKIP  an answer past its end: in production the test hook that makes a challenge end in 2 s is off')
  else {
    await easy({ seconds: 2 })
    const shortLived = await answer('sign-up')
    await easy()
    await sleep(3100)
    check('an answer past its challenge’s end (2 s here): refused', true, refused(await register('expired', {}, shortLived)))
    tried.push('expired')
  }
  check('…none of them made an account', tried.map(() => 0), await (async () => { const n = []; for (const tag of tried) n.push(await accounts(tag)); return n })())
  // (3) one answer, many times at once
  const one = await answer('sign-up')
  const rush = await Promise.all(Array.from({ length: 20 }, (_, i) => register(`rush${i}`, {}, one)))
  console.log(`  one answer sent 20 times at once: ${rush.filter((r) => r.status === 200).length} accounts, ${rush.filter(refused).length} refused`)
  check('one answer sent 20 times at once: exactly one account', [1, 19], [rush.filter((r) => r.status === 200).length, rush.filter(refused).length])
  check('…and again afterwards: refused', true, refused(await register('again', {}, one)))
  check('a real answer: the account', 200, (await register('real', {}, await answer('sign-up'))).status)
  check('signing in never asks', 200, (await signIn(email('real'))).status)
  await query(`update instance_settings set open_registration = false where id = 1`)

  // ------------------------------------------------------------ invites: asked the same, before anything is claimed
  const useOf = async (id) => (await query(`select use_count, sign_ups from invites where id = $1`, [id]))[0]
  const inst = await fixtureInvite({ maxUses: 3 }); fixtures.push(inst.id)
  check('an instance invite, no answer: refused, no use taken', [true, { use_count: 0, sign_ups: 0 }], [refused(await register('instnone', { inviteCode: inst.code })), await useOf(inst.id)])
  check('…a reset answer: refused, no use taken', [true, 0], [refused(await register('instreset', { inviteCode: inst.code }, await answer('reset'))), (await useOf(inst.id)).use_count])
  check('…with an answer: the account, one use', [200, 1], [(await register('instok', { inviteCode: inst.code }, await answer())).status, (await useOf(inst.id)).use_count])
  const host = await fixtureInvite({ maxUses: 2, grantsHost: true }); fixtures.push(host.id)
  check('a host invite, no answer: refused', true, refused(await register('hostnone', { inviteCode: host.code })))
  check('…with an answer: the account', 200, (await register('hostok', { inviteCode: host.code }, await answer())).status)
  const server = (await http(O.cookie, 'POST', '/api/servers', { name: 'Check Hall' })).json.server
  const sInvite = (await http(O.cookie, 'POST', `/api/servers/${server.id}/invites`, {})).json.invite
  const [sRow] = await query(`select id from invites where code = $1`, [sInvite.code])
  check('a server invite, no answer: refused, no use or sign-up counted', [true, { use_count: 0, sign_ups: 0 }], [refused(await register('srvnone', { inviteCode: sInvite.code })), await useOf(sRow.id)])
  check('…a wrong number: refused', true, refused(await register('srvwrong', { inviteCode: sInvite.code }, { [CHECK_HEADER]: await wrongNumber() })))
  const srvOne = await answer()
  const srvRush = await Promise.all([0, 1, 2, 3, 4].map((i) => register(`srvrush${i}`, { inviteCode: sInvite.code }, srvOne)))
  check('…one answer five times at once: one account, one use', [1, 1], [srvRush.filter((r) => r.status === 200).length, (await useOf(sRow.id)).use_count])
  // A public server's Join link (an invite of its own, public_join)
  await query(`update instance_settings set public_servers = true where id = 1`)
  await query(`update servers set public = true where id = $1`, [server.id])
  const [creator] = await query(`select id from "user" where role = 'creator' order by created_at limit 1`)
  const [join] = await query(`insert into invites (code, server_id, created_by_id, public_join) values ($1, $2, $3, true) returning id, code`, [`chk${T}`.slice(0, 20), server.id, creator.id])
  fixtures.push(join.id)
  check('a public server’s Join link, no answer: refused, no use taken', [true, 0], [refused(await register('joinnone', { inviteCode: join.code })), (await useOf(join.id)).use_count])
  check('…with an answer: the account', 200, (await register('joinok', { inviteCode: join.code }, await answer())).status)
  // F2's cap: four at once on a cap of one, each with its own good answer, make one account
  await http(A.cookie, 'PATCH', '/api/instance', { serverInviteSignUps: 1 })
  const capped = (await http(O.cookie, 'POST', `/api/servers/${server.id}/invites`, {})).json.invite
  const answers = await Promise.all([0, 1, 2, 3].map(() => answer()))
  // (with named limits on, this run's sign-ups from one address have used up its count: the count isn't what's tried here)
  for (const key of await redis.keys('limit:signUp:*')) await redis.del(key)
  const capRush = await Promise.all(answers.map((h, i) => register(`cap${i}`, { inviteCode: capped.code }, h)))
  check('four at once on a cap of one, each with a good answer: one account, three told it has made all it may', [1, 3],
    [capRush.filter((r) => r.status === 200).length, capRush.filter((r) => r.json?.code === 'INVITE_SIGN_UPS_USED').length])
  await http(A.cookie, 'PATCH', '/api/instance', { serverInviteSignUps: original.server_invite_sign_ups })

  // ------------------------------------------------------------ what never asks
  const viaToken = await http(null, 'POST', '/api/auth/sign-in/social', { provider: 'google', idToken: { token: 'x.y.z' }, callbackURL: `${ORIGIN}/` })
  check('signing in with an ID token is still refused (0.9.21)', [400, true], [viaToken.status, /ID token isn’t supported/.test(viaToken.json?.message ?? '')])
  const bot = await http(O.cookie, 'POST', '/api/bots', { name: 'Check Bot' })
  check('a bot is made with no answer', 201, bot.status)
  const asBot = await http(null, 'POST', '/api/auth/sign-up/email', { email: email('bybot'), password: PASSWORD, name: 'By Bot', acceptAbout: true, inviteCode: inst.code }, { Authorization: `Bearer ${bot.json?.token}` })
  check('…and its token signs nobody up without an answer (the same refusal as anyone)', [true, 0], [refused(asBot), await accounts('bybot')])
  if (bot.json?.bot?.id) await http(O.cookie, 'DELETE', `/api/bots/${bot.json.bot.id}`)

  // ------------------------------------------------------------ a forgotten password
  await clearResetLimits()
  const ask = (address, headers = {}) => http(null, 'POST', '/api/password-resets/request', { email: address }, headers)
  const openRequests = async () => Number((await query(`select count(*) from password_reset_requests where user_id = $1 and status = 'open'`, [U.id]))[0].count)
  await query(`delete from password_reset_requests where user_id = $1`, [U.id])
  const askNone = await ask(U.email)
  check('email off, asking the Admins with no answer: refused, no request', [true, 0], [refused(askNone), await openRequests()])
  check('…in the old page’s words', OLD_PAGE, askNone.json?.message)
  const askWrong = await ask(U.email, await answer('sign-up'))
  check('…a sign-up answer for it: refused, in the words for an answer that didn’t come through', [true, TRY_AGAIN], [refused(askWrong), askWrong.json?.message])
  const askOk = await ask(U.email, await answer('reset')), askNobody = await ask(`nobody-${T}@test.local`, await answer('reset'))
  check('…with an answer: the same reply for an account and for nobody, and a request', [200, true, 1],
    [askOk.status, JSON.stringify(askOk.json) === JSON.stringify(askNobody.json), await openRequests()])
  await query(`delete from password_reset_requests where user_id = $1`, [U.id])
  savedEmail = await takeOverEmail()
  await emailOn(`Slandr Check <no-reply-${T}@test.local>`)
  const mailed = async (address) => (await inbox(address)).length
  const byMail = (address, headers = {}) => http(null, 'POST', '/api/auth/request-password-reset', { email: address, redirectTo: `${ORIGIN}/reset-password` }, headers)
  const before = await mailed(U.email)
  const mailNone = await byMail(U.email)
  await sleep(1200)
  check('email on, a reset link with no answer: refused, nothing sent', [true, before], [refused(mailNone), await mailed(U.email)])
  check('…in the old page’s words', OLD_PAGE, mailNone.json?.message)
  const spentReset = await answer('reset')
  await byMail(`nobody-spent-${T}@test.local`, spentReset)
  const mailSpent = await byMail(U.email, spentReset)
  check('…an answer already spent: refused, in the words for an answer that didn’t come through', [true, TRY_AGAIN], [refused(mailSpent), mailSpent.json?.message])
  const mailOk = await byMail(U.email, await answer('reset')), mailNobody = await byMail(`nobody-${T}@test.local`, await answer('reset'))
  check('…with an answer: the same reply for an account and for nobody', [200, true], [mailOk.status, JSON.stringify(mailOk.json) === JSON.stringify(mailNobody.json)])
  check('…and the link arrives', before + 1, (await waitForMail(U.email, before + 1)).length)

  // ------------------------------------------------------------ the confirmation link (W1 N2): signed in, your own address
  await clearResetLimits()
  const resend = (cookie, address, headers = {}) => http(cookie, 'POST', '/api/auth/send-verification-email', { email: address, callbackURL: `${ORIGIN}/verified` }, headers)
  for (const kind of ['altcha', 'off']) {
    await query(`update instance_settings set sign_up_check = $1 where id = 1`, [kind])
    const out = await resend(null, U.email)
    await sleep(800)
    check(`check ${kind}: asked for signed out, refused (401), nothing sent`, [401, 'SIGN_IN_FIRST', 0], [out.status, out.json?.code, (await inbox(U.email)).filter((m) => /^Confirm your email/.test(m.subject)).length])
  }
  await query(`update instance_settings set sign_up_check = 'altcha' where id = 1`)
  const other = await resend(O.cookie, U.email)
  await sleep(800)
  check('signed in, for someone else’s address: refused (400), nothing sent', [400, 'NOT_YOUR_EMAIL', 0], [other.status, other.json?.code, (await inbox(U.email)).filter((m) => /^Confirm your email/.test(m.subject)).length])
  check('…nor with a bot’s token', 401, (await resend(null, U.email, { Authorization: 'Bearer slandr_not-a-real-token-at-all-0000000000000000' })).status)
  const own = await resend(U.cookie, U.email.toUpperCase())
  check('signed in, your own address (any case): sent', [200, 1], [own.status, (await waitForMail(U.email, before + 2)).filter((m) => /^Confirm your email/.test(m.subject)).length])

  // ------------------------------------------------------------ the real difficulty: the suite's own native solver
  await redis.del(TEST_KEY)
  const times = []
  for (let i = 0; i < 20; i++) {
    const ch = await checkChallenge('sign-up')
    const t0 = performance.now()
    solveCheck(ch)
    times.push(performance.now() - t0)
  }
  const real = await checkChallenge('sign-up')
  console.log(`  the real difficulty: range ${real.maxnumber}; native Node solves in ${median(times).toFixed(1)} ms (median of 20), the slowest ${Math.max(...times).toFixed(1)} ms: ${(1000 / (times.reduce((a, b) => a + b, 0) / times.length)).toFixed(1)} answers a second on one core`)
  check('the real difficulty is the fixed one (lib/signUpCheck.ts)', 200_000, real.maxnumber)
  await easy()

  // ------------------------------------------------------------ a place given back to its own window only (k4c)
  // lib/rateLimit.ts's reserve and giveBack against this lane's Redis (give-back.oracle.ts): a sign-up through a group
  // invite answered after its window ended gives nothing back to the next window (before k4c it lowered that count)
  const oracle = spawnSync(`${REPO}/apps/server/node_modules/.bin/tsx`, ['test/integration/give-back.oracle.ts'], {
    cwd: `${REPO}/apps/server`, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, RATE_LIMITS: 'on', NODE_ENV: 'test', REDIS_URL: envVar('REDIS_URL'), DATABASE_URL: envVar('DATABASE_URL') ?? process.env.DATABASE_URL, BETTER_AUTH_SECRET: envVar('BETTER_AUTH_SECRET') ?? 'give-back-oracle-only-not-a-secret-0000' },
  })
  const backs = JSON.parse(/^ORACLE (.*)$/m.exec(oracle.stdout ?? '')?.[1] ?? 'null')
  if (!backs) console.log(`  (give-back.oracle.ts: ${(oracle.stderr || oracle.error?.message || '').slice(-400)})`)
  check('a place given back after its window ended takes nothing from the next window’s count; one inside its window is', ['1', '0'], [backs?.afterLate, backs?.afterOwn])

  // ------------------------------------------------------------ the limits (named limits on, addresses of their own)
  if (!LIMITS_ON || envVar('TRUST_PROXY') !== 'true') {
    console.log('  SKIP  the limits: named limits off, or no TRUST_PROXY=true to give each part an address of its own')
  } else {
    const from = (n) => ({ 'X-Forwarded-For': `203.0.113.${n}` })
    await forget('limit:*')
    // API_REQUESTS_PER_ADDRESS is the server's (600 unless set); the troubleshooting page's campus row for 300 people is 3600
    const scale = Math.max(1, Number(envVar('API_REQUESTS_PER_ADDRESS') ?? 600) / 600)
    const grown = (n) => Math.min(1_000_000, Math.max(n, Math.floor(n * scale)))
    // The challenge route: 300 a minute per address (scaled)
    const challengeMax = grown(300)
    const asked = []
    for (let i = 0; i <= challengeMax; i++) asked.push((await fetch(`${BASE}/api/sign-up-check/challenge?for=sign-up`, { headers: from(7) })).status)
    console.log(`  ${challengeMax + 1} challenges from one address in a minute: ${asked.filter((s) => s === 429).length} refused, the first at ${asked.indexOf(429) + 1}`)
    check(`the challenge route: the ${challengeMax + 1}th in a minute from one address refused (429)`, [challengeMax, 429], [asked.indexOf(429), asked[challengeMax]])
    check('…another address is untouched', 200, (await fetch(`${BASE}/api/sign-up-check/challenge?for=sign-up`, { headers: from(8) })).status)
    await forget('limit:*')
    // ---------------------------------------------------------- the counts (K4-D2): a campus behind one address
    const openMax = grown(10)
    console.log(`  API_REQUESTS_PER_ADDRESS ${600 * scale}: open registration's ${openMax} an hour from one address while the check is on, 10 while it's off`)
    const signUpFrom = async (tag, n, extra = {}) => register(tag, extra, { ...from(n), ...(await checkAnswer('sign-up', from(n))) })
    await query(`update instance_settings set open_registration = true where id = 1`)
    // Open registration, the check on: good answers from one address pass it, and the address's count holds (scaled)
    const opened = []
    for (let i = 0; i < 300 && !opened.includes(429); i++) opened.push((await signUpFrom(`open${i}`, 9)).status)
    console.log(`  open registration, the check on, good answers from one address: ${opened.filter((s) => s === 200).length} made, the first refusal at ${opened.indexOf(429) + 1}`)
    check(`…open registration, the check on: the ${openMax + 1}th sign-up in the hour from one address refused (429)`, [openMax, 429], [opened.indexOf(429), opened[openMax]])
    const flood = await Promise.all(Array.from({ length: 30 }, (_, i) => register(`flood${i}`, {}, from(10))))
    check('…a flood with no answer from an address uses none of its count', [30, 200], [flood.filter(refused).length, (await signUpFrom('afterflood', 10)).status])
    // …and with the check off, 10 an hour whatever API_REQUESTS_PER_ADDRESS says
    await query(`update instance_settings set sign_up_check = 'off' where id = 1`)
    const unchecked = []
    for (let i = 0; i < 11; i++) unchecked.push((await register(`off${i}`, {}, from(11))).status)
    check('…open registration, the check off: the 11th sign-up in the hour from one address refused, as before', [10, 429], [unchecked.indexOf(429), unchecked[10]])
    await query(`update instance_settings set sign_up_check = 'altcha', open_registration = false where id = 1`)
    // Through a group invite (k4c, S122: an Admin's instance invite ticked "for a group"): 300 students in a lecture, one
    // address, one 300-use group invite, each with an answer, and one in 15 first typing a password too short (fix round 2:
    // honest failures mustn't lock the hall out)
    const lecture = await fixtureInvite({ maxUses: 300, expiresAt: new Date(Date.now() + 3600_000), forGroup: true }); fixtures.push(lecture.id)
    const t0 = Date.now()
    const hall = [], typos = []
    for (let i = 0; i < 300; i++) {
      // (this sends 300 in well under a minute, where a lecture takes several: the per-minute counts of one address, the
      // challenges' 300 and the API's 600 signed-out requests at API_REQUESTS_PER_ADDRESS=600, are tried elsewhere, so
      // they're set aside here; at the campus row's 3600 neither is reached)
      if (i % 125 === 124) { await forget('limit:signUpChallenge:*'); await forget('limit:api:*') }
      if (i % 15 === 14) typos.push((await signUpFrom(`hall${i}`, 12, { inviteCode: lecture.code, password: 'short' })).status)
      hall.push(await signUpFrom(`hall${i}`, 12, { inviteCode: lecture.code }))
    }
    const hallSeconds = (Date.now() - t0) / 1000
    console.log(`  300 sign-ups from one address through a 300-use group invite, ${typos.length} typing mistakes first (${typos.filter((x) => x === 429).length} refused 429): ${hall.filter((r) => r.status === 200).length} made, ${hall.filter((r) => r.status === 429).length} refused, in ${hallSeconds.toFixed(0)} s`)
    check('300 sign-ups from one address through a 300-use group invite, one in 15 mistyping first, each with its own answer: none refused, inside 10 minutes', [300, 0, 20, 0, true],
      [hall.filter((r) => r.status === 200).length, hall.filter((r) => r.status !== 200).length, typos.length, typos.filter((x) => x === 429).length, hallSeconds < 600])
    check('…the 301st: the invite is used up (410), not the address’s count', 410, (await signUpFrom('hall300', 12, { inviteCode: lecture.code })).status)
    // …and all 300 at once (fix round 2: a burst past the address's 10 mustn't climb a count and lock it): answers solved
    // first, the per-minute counts set aside as above
    const rushIn = await fixtureInvite({ maxUses: 300, expiresAt: new Date(Date.now() + 3600_000), forGroup: true }); fixtures.push(rushIn.id)
    const rushAnswers = []
    for (let i = 0; i < 300; i++) { if (i % 250 === 249) await forget('limit:signUpChallenge:*'); rushAnswers.push(await checkAnswer('sign-up', from(41))) }
    await forget('limit:signUpChallenge:*'); await forget('limit:api:*')
    const burst = await Promise.all(rushAnswers.map((h, i) => register(`burst${i}`, { inviteCode: rushIn.code }, { ...from(41), ...h })))
    console.log(`  300 at once from one address through a 300-use group invite: ${burst.filter((r) => r.status === 200).length} made, ${burst.filter((r) => r.status === 429).length} refused`)
    check('300 at once from one address through a 300-use group invite: all made, none refused', [300, 0], [burst.filter((r) => r.status === 200).length, burst.filter((r) => r.status !== 200).length])
    // A member's own server invite (fix round 1, B1): any member who can invite makes one with max uses 1000, and it is
    // no Admin's sizing, so it keeps the address's count (open registration's, scaled while the check is on)
    const M = await signUp(P, 'mia', 'Mia Member', { host: false }); users.push(M)
    await joinByInvite(O, server.id, M)
    const own = (await http(M.cookie, 'POST', `/api/servers/${server.id}/invites`, { maxUses: 1000 })).json?.invite
    const viaOwn = []
    for (let i = 0; i <= openMax; i++) viaOwn.push((await signUpFrom(`own${i}`, 30, { inviteCode: own?.code })).status)
    console.log(`  a member's own 1000-use server invite, one address: ${viaOwn.filter((x) => x === 200).length} made, the first refusal at ${viaOwn.indexOf(429) + 1}`)
    check(`a member’s own 1000-use server invite from one address: ${openMax} an hour, as open registration (the ${openMax + 1}th refused)`, [openMax, 429], [viaOwn.indexOf(429), viaOwn[openMax]])
    // ---------------------------------------------------------- group invites (k4c, S122): only a ticked invite lifts the hour
    // (each part from an address of its own; `openMax` is open registration's count, which every other invite keeps)
    const tries = async (code, n, count, tag) => { const out = []; for (let i = 0; i < count; i++) out.push((await signUpFrom(`${tag}${i}`, n, { inviteCode: code })).status); return out }
    const heldAt = (statuses) => [statuses.indexOf(429), statuses[openMax]]
    // An Admin's 300-use instance invite, unticked: the address's count, one by one and all at once
    const unticked = await fixtureInvite({ maxUses: 300, expiresAt: new Date(Date.now() + 3600_000) }); fixtures.push(unticked.id)
    const oneByOne = await tries(unticked.code, 100, openMax + 1, 'untick')
    console.log(`  an Admin's 300-use instance invite, unticked, one address: ${oneByOne.filter((x) => x === 200).length} made, the first refusal at ${oneByOne.indexOf(429) + 1}`)
    check(`an Admin’s 300-use instance invite, unticked: the address’s ${openMax} an hour (the ${openMax + 1}th refused)`, [openMax, 429], heldAt(oneByOne))
    const atOnceAnswers = []
    for (let i = 0; i < openMax + 10; i++) atOnceAnswers.push(await checkAnswer('sign-up', from(101)))
    const atOnce = await Promise.all(atOnceAnswers.map((h, i) => register(`untickrush${i}`, { inviteCode: unticked.code }, { ...from(101), ...h })))
    check(`…${openMax + 10} at once: ${openMax} made, the rest refused (429)`, [openMax, 10], [atOnce.filter((r) => r.status === 200).length, atOnce.filter((r) => r.status === 429).length])
    // An Admin's ticked instance invite (fix round 1, N1): lifted while its maker holds Manage access, as a server's while
    // its maker holds Manage server; once they're demoted, or deactivated (an Admin still), the address's count
    const IA = await signUp(P, 'ivy', 'Ivy Admin', { host: false }); users.push(IA)
    await setRank(IA.id, 'admin')
    const ivyGroup = (await http(IA.cookie, 'POST', '/api/instance/invites', { forGroup: true, maxUses: 300 })).json?.invite
    const ivyWhile = await tries(ivyGroup?.code, 111, openMax + 2, 'ivywhile')
    check('an Admin’s ticked instance invite lifts the hour while its maker holds Manage access', [openMax + 2, 0], [ivyWhile.filter((x) => x === 200).length, ivyWhile.filter((x) => x === 429).length])
    await setRank(IA.id, 'member')
    const ivyDemoted = await tries(ivyGroup?.code, 112, openMax + 1, 'ivydemoted')
    check(`…its maker demoted (no Manage access): ${openMax} an hour (the ${openMax + 1}th refused)`, [openMax, 429], heldAt(ivyDemoted))
    await setRank(IA.id, 'admin')
    await query(`update "user" set deactivated_at = now() where id = $1`, [IA.id])
    const ivyGone = await tries(ivyGroup?.code, 113, openMax + 1, 'ivygone')
    await query(`update "user" set deactivated_at = null where id = $1`, [IA.id])
    check(`…its maker deactivated (an Admin still): ${openMax} an hour`, [openMax, 429], heldAt(ivyGone))
    // A server's group invite: lifted while Access allows them and its maker holds Manage server
    await query(`update instance_settings set server_group_invites = true where id = 1`)
    const ownerGroup = (await http(O.cookie, 'POST', `/api/servers/${server.id}/invites`, { forGroup: true, maxUses: 100 })).json?.invite
    const viaGroup = await tries(ownerGroup?.code, 102, openMax + 5, 'srvgroup')
    check(`a server’s group invite, its owner’s: past the address’s ${openMax} (${openMax + 5} made, none refused)`, [openMax + 5, 0], [viaGroup.filter((x) => x === 200).length, viaGroup.filter((x) => x === 429).length])
    // …its maker loses Manage server: the role taken away, or they leave
    const G1 = await signUp(P, 'gail', 'Gail Manager', { host: false }), G2 = await signUp(P, 'gus', 'Gus Manager', { host: false }); users.push(G1, G2)
    await joinByInvite(O, server.id, G1, G2)
    const managers = (await http(O.cookie, 'POST', `/api/servers/${server.id}/roles`, { name: 'Managers', permissions: String(1 << 12) })).json?.role
    for (const g of [G1, G2]) await http(O.cookie, 'PUT', `/api/servers/${server.id}/roles/${managers?.id}/members/${g.id}`)
    const g1Invite = (await http(G1.cookie, 'POST', `/api/servers/${server.id}/invites`, { forGroup: true, maxUses: 100 })).json?.invite
    const g2Invite = (await http(G2.cookie, 'POST', `/api/servers/${server.id}/invites`, { forGroup: true, maxUses: 100 })).json?.invite
    const g1While = await tries(g1Invite?.code, 103, openMax + 2, 'g1while')
    check('a manager’s group invite lifts the hour while they hold Manage server', [openMax + 2, 0], [g1While.filter((x) => x === 200).length, g1While.filter((x) => x === 429).length])
    const unrole = await http(O.cookie, 'DELETE', `/api/servers/${server.id}/roles/${managers?.id}/members/${G1.id}`)
    const g1After = await tries(g1Invite?.code, 104, openMax + 1, 'g1after')
    check(`…the role taken away: its next sign-ups count ${openMax} an hour (the ${openMax + 1}th refused)`, [true, openMax, 429], [unrole.status < 300, ...heldAt(g1After)])
    const left = await http(G2.cookie, 'DELETE', `/api/servers/${server.id}/leave`)
    const g2After = await tries(g2Invite?.code, 105, openMax + 1, 'g2after')
    check(`…its maker left the server: ${openMax} an hour`, [true, openMax, 429], [left.status < 300, ...heldAt(g2After)])
    // …Access turned off after it was made: stops lifting at once
    await query(`update instance_settings set server_group_invites = false where id = 1`)
    const ownerOff = await tries(ownerGroup?.code, 106, openMax + 1, 'srvoff')
    check(`a server’s group invite once Access stops allowing them: ${openMax} an hour at once`, [openMax, 429], heldAt(ownerOff))
    await query(`update instance_settings set server_group_invites = true where id = 1`)
    // …"Server invites can create accounts" turned off with the switch still on (fix round 2, S1): Access hides the switch
    // then, so it counts as off. With Open registration on (server invites still let people in), the address's own count,
    // as Open registration's with no invite; and no new group invite
    await query(`update instance_settings set server_invites_create_accounts = false, open_registration = true where id = 1`)
    const hidden = await tries(ownerGroup?.code, 114, openMax + 4, 'srvhidden')
    const hiddenNew = await http(O.cookie, 'POST', `/api/servers/${server.id}/invites`, { forGroup: true, maxUses: 100 })
    console.log(`  the switch on but hidden (server invites make no accounts), Open registration on: ${hidden.filter((x) => x === 200).length} made, ${hidden.filter((x) => x === 429).length} refused`)
    check(`…the switch on but hidden (server invites make no accounts), Open registration on: ${openMax} made and 4 refused (429), as with no invite; a new group invite refused (403 GROUP_INVITES_OFF)`,
      [openMax, 4, 403, 'GROUP_INVITES_OFF'], [hidden.filter((x) => x === 200).length, hidden.filter((x) => x === 429).length, hiddenNew.status, hiddenNew.json?.code])
    await query(`update instance_settings set server_invites_create_accounts = true, open_registration = false where id = 1`)
    // Access's per-invite cap still applies to a server's group invite (decided: it stays under Access's cap)
    await http(A.cookie, 'PATCH', '/api/instance', { serverInviteSignUps: 25 })
    const cappedGroup = (await http(O.cookie, 'POST', `/api/servers/${server.id}/invites`, { forGroup: true, maxUses: 100 })).json?.invite
    const underCap = []
    for (let i = 0; i < 26; i++) underCap.push(await signUpFrom(`capgroup${i}`, 107, { inviteCode: cappedGroup?.code }))
    check('a 100-use server group invite under Access’s cap of 25: 25 accounts, the 26th told it has made all it may', [25, 'INVITE_SIGN_UPS_USED'],
      [underCap.filter((r) => r.status === 200).length, underCap[25].json?.code])
    await http(A.cookie, 'PATCH', '/api/instance', { serverInviteSignUps: original.server_invite_sign_ups })
    await query(`update instance_settings set server_group_invites = false where id = 1`)
    // 20 at once on a group invite with 5 uses left: exactly 5 accounts, and its count of uses exact
    const five = await fixtureInvite({ maxUses: 5, expiresAt: new Date(Date.now() + 3600_000), forGroup: true }); fixtures.push(five.id)
    const fiveAnswers = []
    for (let i = 0; i < 20; i++) fiveAnswers.push(await checkAnswer('sign-up', from(108)))
    const fiveRush = await Promise.all(fiveAnswers.map((h, i) => register(`five${i}`, { inviteCode: five.code }, { ...from(108), ...h })))
    check('20 at once on a group invite with 5 uses: 5 accounts, 5 uses', [5, 5], [fiveRush.filter((r) => r.status === 200).length, (await useOf(five.id)).use_count])
    await forget('limit:signUpChallenge:*'); await forget('limit:api:*')
    // Through a group invite, failed tries count for the address (its signUpInvite, 500 an hour, scaled) and the invite's
    // uses for the accounts (fix rounds 1 and 2): a stranger's junk takes neither the invite nor the address from the rest
    const pair = await fixtureInvite({ maxUses: 2, forGroup: true }); fixtures.push(pair.id)
    const backstop = grown(500)
    const junk = []
    // (the per-minute counts set aside as above: this sends hundreds in a minute)
    for (let i = 0; i <= backstop + 2; i++) {
      if (i % 125 === 124) { await forget('limit:signUpChallenge:*'); await forget('limit:api:*') }
      junk.push((await http(null, 'POST', '/api/auth/sign-up/email', { email: email(`junk${i}`), password: 'short', name: 'Junk', acceptAbout: true, inviteCode: pair.code }, { ...from(31), ...(await checkAnswer('sign-up', from(31))) })).status)
    }
    console.log(`  ${junk.length} junk tries through a group invite from one address: the first refusal at ${junk.indexOf(429) + 1}`)
    check(`junk through a group invite from one address: the ${backstop + 1}th try refused (429), and the refused ones don’t count (the count stays at ${backstop})`, [backstop, 429, 429, String(backstop)],
      [junk.indexOf(429), junk[backstop], junk[backstop + 2], await redis.get(`limit:signUpInvite:ip:203.0.113.31`)])
    const spray = []
    for (let i = 0; i < 40; i++) spray.push((await register(`spray${i}`, { inviteCode: pair.code, password: 'short' }, { ...from(60 + i), ...(await checkAnswer('sign-up', from(60 + i))) })).status)
    const honest = await signUpFrom('honest', 32, { inviteCode: pair.code })
    console.log(`  40 junk tries through a two-use group invite from 40 addresses (${spray.filter((x) => x === 429).length} refused), then a newcomer: ${honest.status}`)
    check('…40 more from 40 addresses, then a newcomer from another: in (the invite isn’t spent by tries)', [0, 200], [spray.filter((x) => x === 429).length, honest.status])
    // A forgotten password: 30 people on one address in a minute, the check on (K1's resetRequest, 5 in 10 minutes, and
    // 10 an hour from one address, both scaled); 3 an hour for one email whatever the address
    const resetMax = Math.min(grown(5), grown(10))
    const people = made.filter((u) => /-hall\d+-/.test(u.email)).slice(0, 30)
    const mailsBefore = []
    for (const u of people) mailsBefore.push((await inbox(u.email)).length)
    const resets = []
    for (const u of people) resets.push((await http(null, 'POST', '/api/auth/request-password-reset', { email: u.email, redirectTo: `${ORIGIN}/reset-password` }, { ...from(14), ...(await checkAnswer('reset', from(14))) })).status)
    await sleep(2500)
    let mailed30 = 0
    for (const [i, u] of people.entries()) mailed30 += (await inbox(u.email)).length - mailsBefore[i]
    console.log(`  30 people on one address ask for reset links, the check on: ${resets.filter((s) => s === 200).length} answered, ${resets.filter((s) => s === 429).length} refused, ${mailed30} mails`)
    check(`…30 people on one address ask for reset links: ${Math.min(30, resetMax)} sent, the rest refused`, [Math.min(30, resetMax), Math.min(30, resetMax)], [resets.filter((s) => s === 200).length, mailed30])
    await forget('limit:resetRequest:*')
    await forget('limit:reset:*')
    const one4 = []
    for (let i = 0; i < 4; i++) one4.push(await http(null, 'POST', '/api/auth/request-password-reset', { email: people[0].email, redirectTo: `${ORIGIN}/reset-password` }, { ...from(40 + i), ...(await checkAnswer('reset', from(40 + i))) }))
    await sleep(2000)
    check('…one email from four addresses: three links in the hour, the fourth the same answer and nothing sent', [[200, 200, 200, 200], true, mailsBefore[0] + Math.min(1, resetMax) + 3],
      [one4.map((r) => r.status), JSON.stringify(one4[3].json) === JSON.stringify(one4[0].json), (await inbox(people[0].email)).length])
    // The confirmation link again: per account, none per address (30 signed in on one address each ask once; one asks four times)
    const asks30 = []
    for (const u of people) asks30.push((await http(u.cookie, 'POST', '/api/auth/send-verification-email', { email: u.email, callbackURL: `${ORIGIN}/verified` }, from(15))).status)
    check('30 people signed in on one address each ask for their confirmation link: none refused', [30, 0], [asks30.filter((s) => s === 200).length, asks30.filter((s) => s === 429).length])
    const again4 = []
    for (let i = 0; i < 3; i++) again4.push((await http(people[1].cookie, 'POST', '/api/auth/send-verification-email', { email: people[1].email, callbackURL: `${ORIGIN}/verified` }, from(16 + i))).status)
    check('…one account, from new addresses: three in the hour, then refused (429)', [200, 200, 429], again4)
    await forget('limit:*')
  }
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  socket?.disconnect()
  await redis.del(TEST_KEY)
  await query(`update instance_settings set open_registration = $1, sign_up_check = $2, server_invites_create_accounts = $3, server_invite_sign_ups = $4, public_servers = $5, server_group_invites = $6 where id = 1`,
    [original.open_registration, original.sign_up_check, original.server_invites_create_accounts, original.server_invite_sign_ups, original.public_servers, original.server_group_invites])
  if (savedEmail) await restoreEmail(savedEmail)
  for (const id of fixtures) await deleteInvite(id)
  redis.disconnect()
  const servers = (await query(`select id from servers where owner_id = any($1)`, [users.map((u) => u.id)])).map((r) => r.id)
  for (const id of servers) await http(users[2].cookie, 'DELETE', `/api/servers/${id}`).catch(() => {})
  for (const u of [...made, ...users]) {
    const r = await deleteAccount(u.cookie ? u : await signIn(u.email))
    if (r.status !== 200) console.log(`(could not delete ${u.email}: ${r.status})`)
  }
}
await finish()
