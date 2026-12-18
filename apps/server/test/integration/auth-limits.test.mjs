// 0.10.0, K1c: /api/auth's limits are Slandr's (lib/authPaths.ts's AUTH_LIMITS; Better Auth's own limiter, which counted
// every path per address, is off), and wrong passwords at sign-in are counted (lib/passwordChecks.ts): 10 for one email
// from one address and 50 for one email from all of them, in 15 minutes, then 429 TOO_MANY_PASSWORDS with nothing hashed;
// an email with no account counted and answered the same; a completed reset clears an email's counts. Signed-in paths
// count per account (six people behind one address each change their email), get-session only against the API's
// ceiling, the per-address sign-in rate apart from the password count.
// Needs named limits on: a server in production (PRODUCTION_MODE=on, CI's production-mode step) or with RATE_LIMITS=on.
// With TRUST_PROXY=true on the server (and here), the 50-per-email count is tried from six addresses (X-Forwarded-For).
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, http, query, setRank, confirm, envVar, takeOverEmail, emailOn, emailOff, restoreEmail, totpCode, sleep, BASE, ORIGIN, PASSWORD, REPO } from './helpers.mjs'

if (process.env.PRODUCTION_MODE !== 'on' && envVar('RATE_LIMITS') !== 'on') {
  console.log('  SKIP  named limits are off on this server (PRODUCTION_MODE=on, or RATE_LIMITS=on)')
  await finish()
}
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const forget = async (pattern) => { const keys = await redis.keys(pattern); if (keys.length) await redis.del(...keys) }
const P = 'it-authlim'
await forget('limit:*')
await cleanupLeftovers(P)
const users = []
const from = (address) => (address ? { 'X-Forwarded-For': address } : {})
const signInAs = (email, password, address) => fetch(`${BASE}/api/auth/sign-in/email`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'Accept-Language': 'en', ...from(address) }, body: JSON.stringify({ email, password }) })
  .then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }))
const signInWith = (email, password, address, cookie) => fetch(`${BASE}/api/auth/sign-in/email`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'Accept-Language': 'en', ...from(address), ...(cookie && { Cookie: cookie }) }, body: JSON.stringify({ email, password }) })
  .then(async (r) => ({ status: r.status, json: await r.json().catch(() => null), setCookie: r.headers.getSetCookie() }))
let tfId = null
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
try {
  const owner = await signUp(P, 'owner', 'Ola Owner'), admin = await signUp(P, 'admin', 'Ada Admin')
  users.push(owner, admin)
  await setRank(admin.id, 'admin')

  // ------------------------------------------------------------ wrong passwords at sign-in
  const wrong = []
  for (let i = 0; i < 11; i++) {
    // (apart from the per-address rate of sign-ins, 10 a minute, checked below)
    await forget('limit:signInEmail:*')
    const t0 = performance.now()
    const r = await signInAs(owner.email, `wrong-${i}`)
    wrong.push({ status: r.status, code: r.json?.code, ms: performance.now() - t0 })
  }
  console.log(`  11 wrong passwords for one email from one address: ${wrong.map((w) => w.status).join(' ')}; the 11th ${wrong[10].code} in ${wrong[10].ms.toFixed(1)} ms (wrong ones checked: median ${median(wrong.slice(0, 10).map((w) => w.ms)).toFixed(1)} ms)`)
  check('the 11th wrong password for one email from one address: 429 TOO_MANY_PASSWORDS, nothing hashed (well under a check\'s time)',
    [Array(10).fill(401), 429, 'TOO_MANY_PASSWORDS', true], [wrong.slice(0, 10).map((w) => w.status), wrong[10].status, wrong[10].code, wrong[10].ms * 3 < median(wrong.slice(0, 10).map((w) => w.ms))])
  await forget('limit:signInEmail:*')
  check('…the right password too, from that address, while counted', 429, (await signInAs(owner.email, PASSWORD)).status)
  // An email with no account: the same answers, the same count
  const ghost = `${P}-nobody-${Date.now()}@test.local`
  const ghostAnswers = []
  for (let i = 0; i < 11; i++) { await forget('limit:signInEmail:*'); const r = await signInAs(ghost, `wrong-${i}`); ghostAnswers.push(`${r.status} ${r.json?.code}`) }
  check('an email with no account: answered the same (401 INVALID_EMAIL_OR_PASSWORD ten times, then 429 TOO_MANY_PASSWORDS)', [...Array(10).fill('401 INVALID_EMAIL_OR_PASSWORD'), '429 TOO_MANY_PASSWORDS'], ghostAnswers)
  if (envVar('TRUST_PROXY') === 'true') {
    // The owner from another address while one is counted: signs in
    await forget('limit:signInEmail:*')
    check('the owner from another address, with that one counted: signed in', 200, (await signInAs(owner.email, PASSWORD, '198.51.100.7')).status)
    // 50 for one email in all, across addresses
    const many = []
    for (let a = 0; a < 6; a++) for (let i = 0; i < 9; i++) { await forget('limit:signInEmail:*'); many.push((await signInAs(owner.email, `wrong-${a}-${i}`, `203.0.113.${a + 10}`)).status) }
    const firstRefused = many.indexOf(429)
    console.log(`  wrong passwords for one email from six addresses (9 each): the first refused is the ${firstRefused + 1}th (with the 10 from the first address before: the ${firstRefused + 11}th in all)`)
    check('…across six addresses: refused once the email has 50 in all (the 41st here, after the first address\'s 10)', [40, 429], [firstRefused, many[firstRefused]])
  } else console.log('  SKIP  the email\'s count across addresses: TRUST_PROXY isn\'t true here')
  // A completed reset clears the email's counts
  await confirm(admin)
  const link = await http(admin.cookie, 'POST', `/api/instance/users/${owner.id}/reset-password`, { method: 'link' })
  const token = link.json?.url ? new URL(link.json.url).searchParams.get('token') : null
  const reset = await http(null, 'POST', '/api/auth/reset-password', { token, newPassword: `${PASSWORD}-new` })
  await forget('limit:signInEmail:*')
  const after = await signInAs(owner.email, `${PASSWORD}-new`)
  check('a completed password reset clears the email\'s counts: signed in from the counted address', [200, 200], [reset.status, after.status])
  owner.password = `${PASSWORD}-new`
  // (the browser that completed the reset holds the account's pass, fix round 1)
  const passOf = (res) => res.setCookie.map((c) => c.split(';')[0]).find((c) => /^(__Host-)?slandr\.known=/.test(c)) ?? null
  const resetPass = passOf(reset)
  check('a completed reset gives that browser the account\'s pass (HttpOnly)', [true, true], [!!resetPass, reset.setCookie.some((c) => /slandr\.known=/.test(c) && /HttpOnly/i.test(c))])

  // ------------------------------------------------------------ the device pass (fix rounds 1 to 3)
  if (envVar('TRUST_PROXY') === 'true') {
    await forget('limit:signin*'); await forget('limit:signInEmail:*')
    const sessionOf = (res) => res.setCookie.map((c) => c.split(';')[0]).filter((c) => !/^(__Host-)?slandr\.known=/.test(c) && !/=$/.test(c)).join('; ')
    const entries = (pass) => (pass ? pass.split(/=(.*)/s)[1].split('~').filter(Boolean) : [])
    // The pass comes with a password sign-in's answer (fix round 3: only where the right password was typed); a
    // signed-in page asking for its session gets none
    const askSession = async (session, cookie = '') => passOf(await http([session, cookie].filter(Boolean).join('; '), 'GET', '/api/auth/get-session'))
    // (a pass given within 2 s of the password's last change, the reset just above, is ignored: lib/knownDevice.ts's SKEW_MS)
    await sleep(2100)
    const fromHome = await signInWith(owner.email, owner.password, '192.0.2.10')
    const homeSession = sessionOf(fromHome)
    const ownersPass = passOf(fromHome)
    check('the pass comes with a password sign-in that makes a session; a session cookie alone, asking for its session, gets none',
      [200, true, null], [fromHome.status, !!ownersPass, await askSession(homeSession)])
    check('…sealed: the account\'s id isn\'t in it (one entry)', [false, 1], [ownersPass.includes(owner.id), entries(ownersPass).length])
    // A stranger keeps the email-wide count full from six addresses
    const lock = async () => { for (let a = 0; a < 6; a++) for (let i = 0; i < 9; i++) { await forget('limit:signInEmail:*'); await signInAs(owner.email, `spray-${a}-${i}`, `198.18.${a}.${i + 1}`) } }
    await lock()
    await forget('limit:signInEmail:*')
    const adminsPass = passOf(await signInWith(admin.email, PASSWORD, '192.0.2.12'))
    const sealed = entries(ownersPass)[0]
    const flipped = `${ownersPass.split('=')[0]}=${sealed.slice(0, 20)}${sealed[20] === 'A' ? 'B' : 'A'}${sealed.slice(21)}`
    const fresh = await signInWith(owner.email, owner.password, '192.0.2.20')
    const marked = await signInWith(owner.email, owner.password, '192.0.2.21', ownersPass)
    const forged = await signInWith(owner.email, owner.password, '192.0.2.22', flipped)
    const otherAccounts = await signInWith(owner.email, owner.password, '192.0.2.23', adminsPass)
    await forget('limit:signInEmail:*')
    const fromReset = await signInWith(owner.email, owner.password, '192.0.2.24', resetPass)
    console.log(`  the email-wide count full (54 wrong from six addresses): a fresh browser ${fresh.status}, the owner's known browser ${marked.status}, an altered pass ${forged.status}, another account's pass ${otherAccounts.status}, the browser fresh from the reset ${fromReset.status}`)
    check('…with the email-wide count full: a fresh browser refused (429), the owner\'s known browser and the one fresh from the reset get in (200), an altered pass or another account\'s doesn\'t (429)',
      [429, 200, 429, 429, 200], [fresh.status, marked.status, forged.status, otherAccounts.status, fromReset.status])
    // Another site on the same host (http) sets a cookie of the same name first: every copy is read
    await forget('limit:signInEmail:*')
    if (ownersPass.startsWith('slandr.known=')) {
      const shadowed = await signInWith(owner.email, owner.password, '192.0.2.25', `slandr.known=made-up-by-another-site; ${ownersPass}`)
      check('…a copy of the cookie set by another site first doesn\'t hide the real one (200)', 200, shadowed.status)
    } else console.log('  SKIP  a shadowing cookie: the pass is __Host- here (https), which another site can\'t set')
    // The words, by which count refused and whether email is set up (fix round 2)
    await forget('limit:signin*')
    const mail = await takeOverEmail().catch(() => null)
    try {
      if (mail) await emailOn('Slandr <no-reply@test.local>')
      await lock()
      await forget('limit:signInEmail:*')
      const wide = await signInWith(owner.email, owner.password, '192.0.2.26')
      // The count for one address still holds a known browser: ten wrong from it, then the right one refused
      const wrongs = []
      for (let i = 0; i < 10; i++) { await forget('limit:signInEmail:*'); wrongs.push((await signInWith(owner.email, `wrong-k-${i}`, '192.0.2.30', ownersPass)).status) }
      await forget('limit:signInEmail:*')
      const here = await signInWith(owner.email, owner.password, '192.0.2.30', ownersPass)
      check('…but the count for its own address still holds a known browser (10 wrong, then 429), its wrong ones counted', [10, 429], [wrongs.filter((s) => s === 401).length, here.status])
      if (mail) {
        await emailOff()
        await forget('limit:signInEmail:*')
        const noEmail = await signInWith(owner.email, owner.password, '192.0.2.26')
        console.log(`  refused by the email-wide count: "${wide.json?.message}"; by this address's (a known browser): "${here.json?.message}"; with no email set up: "${noEmail.json?.message}"`)
        check('…and the words say which: the email-wide count names a known browser, this address\'s doesn\'t, and with no email set up an Admin is asked',
          [true, false, true, false, true, false],
          [/browser where you’ve used your password before/.test(wide.json?.message), /browser where you’ve used your password before/.test(here.json?.message), /from this network/.test(here.json?.message),
            /Wait up to 15 minutes, or reset your password/.test(noEmail.json?.message), /ask an Admin/.test(noEmail.json?.message), /browser where you’ve used your password before/.test(noEmail.json?.message)])
      } else console.log('  SKIP  the refusal\'s words by count and email: Mailpit isn\'t running here')
    } finally {
      if (mail) await restoreEmail(mail)
    }
    await forget('limit:signin*'); await forget('limit:signInEmail:*')

    // With 2FA on: nothing at the step's answer to the password; the right code that completes that sign-in gives it
    const tf = await signUp(P, 'tf', 'Tia Twofactor')
    tfId = tf.id
    const on = await http(tf.cookie, 'POST', '/api/auth/two-factor/enable', { password: PASSWORD, issuer: 'Slandr test' })
    const key = new URL(on.json.totpURI).searchParams.get('secret')
    const turnedOn = await http(tf.cookie, 'POST', '/api/auth/two-factor/verify-totp', { code: await totpCode(key) })
    await sleep(2100) // (the account's password is only just set: SKEW_MS)
    const step = await signInWith(tf.email, PASSWORD, '192.0.2.40')
    const stepAsk = await askSession(sessionOf(step))
    const coded = await http(sessionOf(step), 'POST', '/api/auth/two-factor/verify-backup-code', { code: on.json.backupCodes[0] })
    console.log(`  2FA: the step ${step.status} (pass ${!!passOf(step)}), asking for the session then ${stepAsk ? 'a pass' : 'none'}; the right code ${coded.status} (pass ${!!passOf(coded)})`)
    check('a password on an account with 2FA: no pass at the step\'s answer or for asking the session; the right code that completes it gives one',
      [200, 200, true, null, null, 200, true], [turnedOn.status, step.status, !!step.json?.twoFactorRedirect, passOf(step), stepAsk, coded.status, !!passOf(coded)])

    // A pass stops counting when the password changes, when sessions are signed out, after a reset and when 2FA is
    // turned off; one given within 2 s of those is ignored too (clocks), so the new ones here come after a pause
    const lockOf = async (email) => { for (let a = 0; a < 6; a++) for (let i = 0; i < 9; i++) { await forget('limit:signInEmail:*'); await signInAs(email, `spray-${a}-${i}`, `198.18.${a}.${i + 1}`) } }
    const countFull = async (email, password, pass, address) => { await lockOf(email); await forget('limit:signInEmail:*'); return (await signInWith(email, password, address, pass)).status }
    const withCount = (pass, address) => countFull(owner.email, owner.password, pass, address)
    const freshPass = async (address, cookie) => { await forget('limit:signin*'); await forget('limit:signInEmail:*'); await sleep(2100); return passOf(await signInWith(owner.email, owner.password, address, cookie)) }
    const NEW = `${PASSWORD}-newer`
    const changed = await http(homeSession, 'POST', '/api/auth/change-password', { currentPassword: owner.password, newPassword: NEW, revokeOtherSessions: true })
    owner.password = NEW
    const homeAfter = sessionOf(changed) || homeSession
    const oldAfterChange = await withCount(ownersPass, '192.0.2.50')
    // (the browser that changed it is given a pass again with the change's answer, stamped past the change: no wait)
    const renewed = passOf(changed)
    const renewedWorks = await withCount(renewed, '192.0.2.51')
    const everywhere = await http(homeAfter, 'DELETE', '/api/users/me/sessions')
    const afterEverywhere = await withCount(renewed, '192.0.2.52')
    const current = await freshPass('192.0.2.48', renewed)
    const currentWorks = await withCount(current, '192.0.2.53')
    // A completed reset: a pass from before it counts for nothing, the reset's own does
    await confirm(admin)
    const link2 = await http(admin.cookie, 'POST', `/api/instance/users/${owner.id}/reset-password`, { method: 'link' })
    const reset2 = await http(null, 'POST', '/api/auth/reset-password', { token: new URL(link2.json.url).searchParams.get('token'), newPassword: `${PASSWORD}-newest` })
    owner.password = `${PASSWORD}-newest`
    const beforeReset = await withCount(current, '192.0.2.54')
    const resetsOwn = await withCount(passOf(reset2), '192.0.2.55')
    console.log(`  with the count full: the pass from before a new password ${oldAfterChange}, the one the change gave its own browser ${renewedWorks}; after signing out everywhere ${afterEverywhere}, given again ${currentWorks}; from before a reset ${beforeReset}, the reset's own ${resetsOwn}`)
    check('…a pass given before a new password (other sessions signed out), before signing out everywhere or before a reset counts for nothing (429); the one the change gave its own browser, and the owner\'s current one, do (200)',
      [200, true, 429, 200, 200, 429, 200, 200, 429, 200], [changed.status, !!renewed, oldAfterChange, renewedWorks, everywhere.status, afterEverywhere, currentWorks, reset2.status, beforeReset, resetsOwn])
    // A sign-up that makes a session: the new account's pass, counting at once
    const su = await signUp(P, 'su', 'Sam Signup')
    users.push(su)
    const suPass = su.cookie.split('; ').find((c) => /^(__Host-)?slandr\.known=./.test(c)) ?? null
    const suWorks = await countFull(su.email, PASSWORD, suPass, '192.0.2.44')
    const suFresh = await countFull(su.email, PASSWORD, null, '192.0.2.45')
    console.log(`  sign-up: a pass ${!!suPass}; with the new account's count full, that browser ${suWorks}, a fresh one ${suFresh}`)
    check('a sign-up that makes a session gives the new account a pass that counts at once (200 with the count full; a fresh browser 429)', [true, 200, 429], [!!suPass, suWorks, suFresh])
    // Turning 2FA off: the pass from the code's sign-in counts until then, and not after
    const tfPass = passOf(coded)
    const tfBefore = await countFull(tf.email, PASSWORD, tfPass, '192.0.2.42')
    const off = await http(sessionOf(coded), 'POST', '/api/auth/two-factor/disable', { password: PASSWORD })
    const tfAfter = await countFull(tf.email, PASSWORD, tfPass, '192.0.2.43')
    console.log(`  2FA off: the pass from the code's sign-in, count full, before ${tfBefore}; turned off ${off.status}; after ${tfAfter}`)
    check('…and turning 2FA off: the pass from before counts for nothing (200, then 429)', [200, 200, 429], [tfBefore, off.status, tfAfter])
    // Signing out: this account's entry goes (the cookie with it when it's the only one), another account's stays
    await forget('limit:signin*'); await forget('limit:signInEmail:*')
    const back = await signInWith(owner.email, owner.password, '192.0.2.60', adminsPass)
    const backSession = sessionOf(back)
    const twoPass = passOf(back)
    const out = await http(`${backSession}; ${twoPass}`, 'POST', '/api/auth/sign-out', {})
    const left = passOf(out)
    const leftWorks = await withCount(left, '192.0.2.61')
    await forget('limit:signin*'); await forget('limit:signInEmail:*')
    const back2 = await signInWith(owner.email, owner.password, '192.0.2.62')
    const onlyPass = passOf(back2)
    const out2 = await http(`${sessionOf(back2)}; ${onlyPass}`, 'POST', '/api/auth/sign-out', {})
    const cleared = out2.setCookie.find((c) => /^(__Host-)?slandr\.known=/.test(c)) ?? ''
    console.log(`  sign-out with the owner's and the Admin's entries: ${entries(twoPass).length} entries before, ${entries(left).length} after, signing the owner in with what's left ${leftWorks}; with the owner's only: "${cleared.split(';').slice(0, 2).join(';')}"`)
    check('signing out takes this account\'s entry out of the pass (another account\'s stays; the cookie goes with the last one)',
      [2, 1, 429, 200, true, true], [entries(twoPass).length, entries(left).length, leftWorks, back2.status, /^(__Host-)?slandr\.known=;/.test(cleared), /max-age=0/i.test(cleared)])
    // A deactivated account's own browser (seams, A-NIT 2): deactivating forgets every pass, so one given since (its right
    // password, a completed reset) counts, and its owner signs in to bring it back while someone fills the email's count
    await forget('limit:signin*'); await forget('limit:signInEmail:*')
    const dz = await signUp(P, 'dz', 'Dee Deactivated')
    users.push(dz); dz.password = PASSWORD
    // (first: a password change that keeps the other sessions still ends the old pass; the browser that changed it gets a new one)
    const dzFirst = await signInWith(dz.email, dz.password, '192.0.2.70')
    await sleep(2100)
    const dzKept = await http(sessionOf(dzFirst), 'POST', '/api/auth/change-password', { currentPassword: dz.password, newPassword: `${PASSWORD}-kept`, revokeOtherSessions: false })
    dz.password = `${PASSWORD}-kept`
    const dzOldPass = await countFull(dz.email, dz.password, passOf(dzFirst), '192.0.2.71')
    const dzOff = await http(sessionOf(dzKept) || sessionOf(dzFirst), 'POST', '/api/users/me/deactivate', { password: dz.password })
    await forget('limit:signin*'); await forget('limit:signInEmail:*'); await sleep(2100)
    const dzIn = await signInWith(dz.email, dz.password, '192.0.2.72')
    const dzPass = passOf(dzIn)
    await lockOf(dz.email); await forget('limit:signInEmail:*')
    const dzBack = await signInWith(dz.email, dz.password, '192.0.2.73', dzPass)
    const dzOn = await http(sessionOf(dzBack), 'POST', '/api/users/me/reactivate', {})
    const dzOff2 = await http(sessionOf(dzBack), 'POST', '/api/users/me/deactivate', { password: dz.password })
    // (b) a completed reset while deactivated: the reset's own pass counts
    await sleep(2100)
    const dzLink = await http(admin.cookie, 'POST', `/api/instance/users/${dz.id}/reset-password`, { method: 'link' })
    const dzReset = await http(null, 'POST', '/api/auth/reset-password', { token: new URL(dzLink.json.url).searchParams.get('token'), newPassword: `${PASSWORD}-dz-reset` })
    dz.password = `${PASSWORD}-dz-reset`
    const dzResetWorks = await countFull(dz.email, dz.password, passOf(dzReset), '192.0.2.74')
    const dzFresh = await countFull(dz.email, dz.password, null, '192.0.2.75')
    console.log(`  deactivated by its owner: password changed keeping other sessions ${dzKept.status}, the old pass with the count full ${dzOldPass}; deactivated ${dzOff.status}; a sign-in gave a pass ${!!dzPass}, with it and the count full ${dzBack.status}, reactivated ${dzOn.json?.reactivated}; deactivated again ${dzOff2.status}, the reset's pass ${dzResetWorks}, a fresh browser ${dzFresh}`)
    check('a password change that keeps the other sessions still ends the old pass (429 with the count full)', [200, 429], [dzKept.status, dzOldPass])
    check('a self-deactivated account: a sign-in gives a pass, which counts with the email\'s count full (200), and brings the account back; a reset\'s pass counts too (200); a fresh browser is still refused (429)',
      [200, true, 200, true, 200, 200, 429], [dzOff.status, !!dzPass, dzBack.status, dzOn.json?.reactivated, dzOff2.status, dzResetWorks, dzFresh])
    // An Admin-deactivated account: its pass lets it sign in, and it still can't bring itself back (403)
    await forget('limit:signin*'); await forget('limit:signInEmail:*')
    const dy = await signUp(P, 'dy', 'Dy Deactivated')
    users.push(dy); dy.password = PASSWORD
    const dyOff = await http(admin.cookie, 'POST', `/api/instance/users/${dy.id}/deactivate`, {})
    await sleep(2100)
    const dyIn = await signInWith(dy.email, dy.password, '192.0.2.76')
    const dyBack = await countFull(dy.email, dy.password, passOf(dyIn), '192.0.2.77')
    await forget('limit:signin*'); await forget('limit:signInEmail:*'); await lockOf(dy.email); await forget('limit:signInEmail:*')
    const dyAgain = await signInWith(dy.email, dy.password, '192.0.2.78', passOf(dyIn))
    const dyOn = await http(sessionOf(dyAgain), 'POST', '/api/users/me/reactivate', {})
    console.log(`  deactivated by an Admin: ${dyOff.status}; a pass ${!!passOf(dyIn)}, with the count full ${dyBack}/${dyAgain.status}, reactivating ${dyOn.status}`)
    check('an Admin-deactivated account: its pass signs it in with the count full (200), reactivating stays refused (403)', [204, true, 200, 200, 403], [dyOff.status, !!passOf(dyIn), dyBack, dyAgain.status, dyOn.status])
    await forget('limit:signin*'); await forget('limit:signInEmail:*')
    // Instance admin → Sign-in turns the email-wide count off (fix round 4): each address still stops at 10
    await forget('limit:signin*'); await forget('limit:signInEmail:*')
    const sw = await signUp(P, 'sw', 'Sid Switch')
    users.push(sw)
    const notAdmin = await http(sw.cookie, 'PATCH', '/api/instance/sign-in', { passwordCountPerEmail: false })
    const turnedOff = await http(admin.cookie, 'PATCH', '/api/instance/sign-in', { passwordCountPerEmail: false })
    try {
      const seen = await http(admin.cookie, 'GET', '/api/instance/sign-in')
      const pub = await http(null, 'GET', '/api/instance')
      const spread = []
      for (let a = 0; a < 6; a++) for (let i = 0; i < 10; i++) { await forget('limit:signInEmail:*'); spread.push((await signInAs(sw.email, `off-${a}-${i}`, `198.19.0.${a + 1}`)).status) }
      await forget('limit:signInEmail:*')
      const eleventh = await signInAs(sw.email, 'off-again', '198.19.0.1')
      await forget('limit:signInEmail:*')
      const another = await signInAs(sw.email, 'off-seventh', '198.19.6.1')
      const turnedOn = await http(admin.cookie, 'PATCH', '/api/instance/sign-in', { passwordCountPerEmail: true })
      await forget('limit:signInEmail:*')
      const onAgain = await signInAs(sw.email, 'on-again', '198.19.7.1')
      const audited = await query(`select details from audit_log where action = 'sign-in.password-count' and actor_id = $1 order by created_at desc limit 2`, [admin.id])
      console.log(`  the email-wide count off: 60 wrong for one email from 6 addresses ${[...new Set(spread)].join('/')} (${spread.filter((x) => x === 429).length} refused); that address's 11th ${eleventh.status}, a 7th address's ${another.status}; turned on again, the next ${onAgain.status} ${onAgain.json?.code}`)
      check('the switch: only for those who manage access (403); off, 60 wrong for one email from 6 addresses all checked (401), an address\'s 11th refused (429), another address\'s taken (401); on again, refused (429)',
        [403, 200, 200, false, Array(60).fill(401), 429, 401, 200, 429],
        [notAdmin.status, turnedOff.status, seen.json?.passwordCountPerEmail === false ? 200 : 0, 'passwordCountPerEmail' in (pub.json?.instance ?? {}), spread, eleventh.status, another.status, turnedOn.status, onAgain.status])
      check('…each change in the audit log', [true, false], audited.map((r) => r.details?.on))
    } finally {
      await http(admin.cookie, 'PATCH', '/api/instance/sign-in', { passwordCountPerEmail: true })
    }
    await forget('limit:signin*'); await forget('limit:signInEmail:*')
  } else console.log('  SKIP  the device pass: TRUST_PROXY isn\'t true here')

  // ------------------------------------------------------------ the per-address rate of sign-ins (apart from the count)
  await forget('limit:signInEmail:*')
  // (10 a minute at API_REQUESTS_PER_ADDRESS 600, growing with it)
  const perMinute = Math.floor(10 * Math.max(1, Number(envVar('API_REQUESTS_PER_ADDRESS') ?? 600) / 600))
  const sweep = []
  for (let i = 0; i < perMinute + 2; i++) sweep.push((await signInAs(`${P}-sweep-${i}-${Date.now()}@test.local`, 'one-guess')).status)
  check(`a different email each time, one password each: refused past the address's ${perMinute} sign-ins in a minute (429)`, [401, 429], [sweep[perMinute - 1], sweep[perMinute]])
  await forget('limit:signInEmail:*')

  // ------------------------------------------------------------ the links in emails grow with the address's scale (seams)
  // A campus behind one address clicking its confirmation and reset links: 100 a minute at API_REQUESTS_PER_ADDRESS 600,
  // growing with it (SCALED); 300 clicks in a minute at 3600 stopped at 100 before
  if (envVar('TRUST_PROXY') === 'true') {
    await forget('limit:authLink:*')
    const links = Math.floor(100 * Math.max(1, Number(envVar('API_REQUESTS_PER_ADDRESS') ?? 600) / 600))
    const click = (i) => fetch(`${BASE}/api/auth/verify-email?token=made-up-${i}`, { redirect: 'manual', headers: { 'X-Forwarded-For': '203.0.113.160' } }).then((r) => r.status)
    const clicks = []
    // (in batches of 300 at once, then the one past the most alone: in a batch, which one the server takes last is its own)
    for (let i = 0; i < links; i += 300) clicks.push(...await Promise.all(Array.from({ length: Math.min(300, links - i) }, (_, j) => click(i + j))))
    clicks.push(await click(links))
    check(`${links + 1} confirmation links clicked behind one address: the first ${links} not refused, the next 429`, [links, 429], [clicks.slice(0, links).filter((s) => s !== 429).length, clicks[links]])
    await forget('limit:authLink:*')
  } else console.log('  SKIP  the links in emails behind one address: TRUST_PROXY isn\'t true here')

  // ------------------------------------------------------------ a cookie on the request moves nothing (fix round 1)
  // Signing up and signing in count per address whoever is signed in: each new account's cookie in turn gave one
  // address 25 more sign-ups, and a spray a fresh count
  if (envVar('TRUST_PROXY') === 'true') {
    await forget('limit:signUp:*'); await forget('limit:signInEmail:*')
    const { fixtureInvite, deleteInvite, cookieOf, checkAnswer, T } = await import('./helpers.mjs')
    // (an ordinary invite: a group invite counts its sign-ups against the invite, not per address, 0.10.0 K4-D2 and k4c)
    const inv = await fixtureInvite({ maxUses: null })
    let cookie = owner.cookie, made = []
    const ups = []
    for (let i = 0; i < 14; i++) {
      const r = await fetch(`${BASE}/api/auth/sign-up/email`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'X-Forwarded-For': '203.0.113.150', Cookie: cookie, ...(await checkAnswer('sign-up', { 'X-Forwarded-For': '203.0.113.150' })) }, body: JSON.stringify({ email: `${P}-cup-${i}-${T}@test.local`, password: PASSWORD, name: `Cup ${i}`, inviteCode: inv.code, acceptAbout: true }) })
      const json = await r.json().catch(() => null)
      ups.push(r.status)
      if (r.status === 200) { const c = cookieOf({ setCookie: r.headers.getSetCookie() }); made.push({ id: json.user.id, email: `${P}-cup-${i}-${T}@test.local`, cookie: c }); cookie = c }
    }
    users.push(...made)
    await deleteInvite(inv.id)
    const spray = []
    for (let i = 0; i < perMinute + 2; i++) spray.push((await fetch(`${BASE}/api/auth/sign-in/email`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'X-Forwarded-For': '203.0.113.151', Cookie: i % 2 ? owner.cookie : (made.at(-1)?.cookie ?? owner.cookie), Authorization: 'Bearer slandr_made_up_token_0000000000' }, body: JSON.stringify({ email: `${P}-spray-${i}-${T}@test.local`, password: 'one-guess' }) })).status)
    console.log(`  sign-ups from one address, each carrying the newest account's cookie: ${ups.join(' ')}; a spray carrying cookies and a token: ${spray.join(' ')}`)
    check('sign-ups carrying a session cookie still count per address (10 an hour: the 11th refused)', [10, 429], [ups.filter((s) => s === 200).length, ups[10]])
    check(`…and a spray of sign-ins carrying cookies and a bot token (${perMinute} a minute: the next refused)`, [401, 429], [spray[perMinute - 1], spray[perMinute]])
    await forget('limit:signUp:*'); await forget('limit:signInEmail:*')
  } else console.log('  SKIP  a cookie on signed-out requests: TRUST_PROXY isn\'t true here')

  // ------------------------------------------------------------ signed-in paths count per account
  const six = []
  for (let i = 0; i < 6; i++) six.push(await signUp(P, `six${i}`, `Six ${i}`, { host: false }))
  users.push(...six)
  const changes = await Promise.all(six.map((u, i) => http(u.cookie, 'POST', '/api/auth/change-email', { newEmail: `${P}-moved-${i}-${Date.now()}@test.local`, callbackURL: `${ORIGIN}/` })))
  const one = []
  for (let i = 0; i < 6; i++) one.push((await http(six[0].cookie, 'POST', '/api/auth/change-email', { newEmail: `${P}-again-${i}-${Date.now()}@test.local`, callbackURL: `${ORIGIN}/` })).status)
  console.log(`  change-email: six people behind one address, once each: ${changes.map((r) => r.status).join(' ')}; one person six more times: ${one.join(' ')}`)
  check('change-email: six people behind one address, once each, none refused (it counted per address: the sixth was)', 0, changes.filter((r) => r.status === 429).length)
  check('…one person past five in ten minutes: refused (429)', true, one.includes(429))
  const sessions = await Promise.all(Array.from({ length: 101 }, () => http(six[1].cookie, 'GET', '/api/auth/get-session')))
  check('101 get-session in a minute by one person: none refused (Better Auth\'s limiter refused the 101st)', 0, sessions.filter((r) => r.status === 429).length)
  // ------------------------------------------------------------ the API's ceilings (RATE_LIMITS=on only: off lifts them)
  if (envVar('RATE_LIMITS') === 'on') {
    await forget('limit:api*')
    const most = Number(envVar('API_REQUESTS_PER_ADDRESS') ?? 600)
    // (300 at a time: thousands at once run out of this machine's ports)
    const out = []
    for (let i = 0; i <= most; i += 300) out.push(...await Promise.all(Array.from({ length: Math.min(300, most + 1 - i) }, () => fetch(`${BASE}/api/instance`).then((r) => r.status))))
    console.log(`  ${most + 1} signed-out requests from one address: ${out.filter((x) => x === 429).length} refused (API_REQUESTS_PER_ADDRESS=${most})`)
    check(`signed out: ${most} requests in a minute from one address taken, the next refused`, [most, 1], [out.filter((x) => x === 200).length, out.filter((x) => x === 429).length])
    await forget('limit:api*')
    // Signed in, each account its own: one flooding is refused past 1,200 while another on the same address goes on
    const flood = []
    for (let i = 0; i < 13; i++) flood.push(...await Promise.all(Array.from({ length: 100 }, () => http(six[2].cookie, 'GET', '/api/users/me').then((r) => r.status))))
    const other = await Promise.all(Array.from({ length: 50 }, () => http(six[3].cookie, 'GET', '/api/users/me').then((r) => r.status)))
    console.log(`  one account, 1,300 requests in a minute: ${flood.filter((x) => x === 429).length} refused; another on the same address meanwhile: ${other.filter((x) => x === 429).length} of 50 refused`)
    check('signed in: one account past 1,200 a minute refused, another on the same address untouched', [100, 0], [flood.filter((x) => x === 429).length, other.filter((x) => x === 429).length])
    await forget('limit:api*')
  } else console.log('  SKIP  the API\'s ceilings: RATE_LIMITS isn\'t on here')
  const words = (await http(six[0].cookie, 'POST', '/api/auth/change-email', { newEmail: `${P}-words-${Date.now()}@test.local`, callbackURL: `${ORIGIN}/` })).json
  check('…a refusal in Slandr\'s words', true, /^That was a lot at once\./.test(words?.message ?? ''))
} finally {
  await forget('limit:*')
  redis.disconnect()
  // (the account with 2FA on, gone with what's its)
  if (tfId) await query(`delete from "user" where id = $1`, [tfId])
  for (const u of users) {
    if (u.password) u.cookie = (await http(null, 'POST', '/api/auth/sign-in/email', { email: u.email, password: u.password })).setCookie.map((c) => c.split(';')[0]).join('; ')
    await query(`delete from audit_log where actor_id = $1 or target_user_id = $1`, [u.id])
    await http(u.cookie, 'POST', '/api/auth/delete-user', { password: u.password ?? PASSWORD })
  }
}
await finish()
