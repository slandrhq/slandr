// Email verification (6.4). An instance setting: off, servers may require
// it, or required everywhere; only while email works. Where it applies,
// unconfirmed accounts (Admins, owners and existing accounts included)
// can't post, and at "everywhere" can't create servers either. The link
// confirms the address, and posting works at once. Runs against Mailpit and
// puts the email settings back after.
import {
  check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, connect, emit, sleep, T, BASE, ORIGIN,
  takeOverEmail, restoreEmail, waitForMail, inbox, clearResetLimits, joinByInvite, fixtureInvite, deleteInvite, PASSWORD, cookieOf, setRank, emailOn, emailOff, checkAnswer } from './helpers.mjs'

const P = 'it-verify'
await cleanupLeftovers(P)
await clearResetLimits()

const post = (socket, channelId) => emit(socket, 'message:send', { channelId, content: `hello ${Math.random()}`, nonce: crypto.randomUUID() })
const linkIn = (mail) => mail?.text.match(/https?:\/\/\S+\/verify-email\?\S+/)?.[0]

let saved
const users = [], sockets = []
try {
  saved = await takeOverEmail()
  await query(`update instance_settings set email_enabled = false, email_verification = 'off' where id = 1`)
  const admin = await signUp(P, 'admin', 'Verify Admin'), owner = await signUp(P, 'owner', 'Verify Owner'), member = await signUp(P, 'member', 'Verify Member')
  users.push(admin, owner, member)
  await setRank(admin.id, 'admin')
  admin.cookie = cookieOf(await http(null, 'POST', '/api/auth/sign-in/email', { email: admin.email, password: PASSWORD }))

  const strict = (await http(owner.cookie, 'POST', '/api/servers', { name: 'Strict' })).json
  const relaxed = (await http(owner.cookie, 'POST', '/api/servers', { name: 'Relaxed' })).json
  await joinByInvite(owner, strict.server.id, member)
  await joinByInvite(owner, relaxed.server.id, member)
  const ownerSocket = await connect(owner), memberSocket = await connect(member)
  sockets.push(ownerSocket, memberSocket)
  const seen = { instance: [], verified: 0 }
  memberSocket.on('instance:updated', ({ instance }) => seen.instance.push(instance.emailVerification))
  memberSocket.on('email:verified', () => seen.verified++)

  // ------------------------------------------------------------ needs email
  check('not without email', 409, (await http(admin.cookie, 'PATCH', '/api/instance', { emailVerification: 'servers' })).status)
  // Email on through Mailpit, written to the settings (the Email page's own checks are email.test.mjs and mail-path.test.mjs).
  await emailOn(`Slandr Test <no-reply-${T}@test.local>`)
  check('email on', true, (await http(null, 'GET', '/api/instance')).json.instance.emailEnabled)
  check('non-admins cannot change it', 403, (await http(owner.cookie, 'PATCH', '/api/instance', { emailVerification: 'servers' })).status)
  check('at Off, the server switch is refused', 409, (await http(owner.cookie, 'PATCH', `/api/servers/${strict.server.id}`, { requireVerifiedEmail: true })).status)
  check('at Off, everyone posts', [true, true], [(await post(memberSocket, strict.defaultChannelId)).success, (await post(ownerSocket, strict.defaultChannelId)).success])

  // ------------------------------------------------------------ servers may require it
  const servers = await http(admin.cookie, 'PATCH', '/api/instance', { emailVerification: 'servers' })
  check('servers may require it', [200, 'servers'], [servers.status, servers.json?.instance?.emailVerification])
  check('public info says so', 'servers', (await http(null, 'GET', '/api/instance')).json.instance.emailVerification)
  check('members cannot flip the server switch', 403, (await http(member.cookie, 'PATCH', `/api/servers/${strict.server.id}`, { requireVerifiedEmail: true })).status)
  const flip = await http(owner.cookie, 'PATCH', `/api/servers/${strict.server.id}`, { requireVerifiedEmail: true })
  check('the owner switches it on', [200, true], [flip.status, flip.json?.server?.requireVerifiedEmail])
  const refused = await post(memberSocket, strict.defaultChannelId)
  check('unconfirmed member refused where required', [false, 'EMAIL_UNVERIFIED', 'Confirm your email to post here.'], [refused.success, refused.code, refused.error])
  check('the owner too', false, (await post(ownerSocket, strict.defaultChannelId)).success)
  check('but not in a server that does not require it', true, (await post(memberSocket, relaxed.defaultChannelId)).success)
  check('creating servers still works', 201, (await http(owner.cookie, 'POST', '/api/servers', { name: 'Third' })).status)
  check('can still read', 200, (await http(member.cookie, 'GET', `/api/servers/${strict.server.id}/channels/${strict.defaultChannelId}/messages`)).status)
  check('nobody was emailed in bulk', 0, (await inbox(member.email)).length + (await inbox(owner.email)).length)

  // ------------------------------------------------------------ everywhere
  const everywhere = await http(admin.cookie, 'PATCH', '/api/instance', { emailVerification: 'everywhere' })
  check('required everywhere', [200, 'everywhere'], [everywhere.status, everywhere.json?.instance?.emailVerification])
  const adminMail = await waitForMail(admin.email)
  check("the Admin's own link goes out at once", [1, true], [adminMail.length, !!linkIn(adminMail[0])])
  check('refused in every server now', false, (await post(memberSocket, relaxed.defaultChannelId)).success)
  const noCreate = await http(owner.cookie, 'POST', '/api/servers', { name: 'Fourth' })
  check('and no new servers', [403, 'EMAIL_UNVERIFIED'], [noCreate.status, noCreate.json?.code])
  await sleep(300)
  check('open tabs are told', true, seen.instance.includes('servers') && seen.instance.includes('everywhere'))

  // A new account gets its link at sign-up.
  const invite = await fixtureInvite()
  const fresh = await http(null, 'POST', '/api/auth/sign-up/email', { email: `${P}-fresh-${T}@test.local`, password: PASSWORD, name: 'Verify Fresh', inviteCode: invite.code, acceptAbout: true }, await checkAnswer('sign-up'))
  await deleteInvite(invite.id)
  users.push({ id: fresh.json?.user?.id, cookie: cookieOf(fresh) })
  check('new accounts get a link at sign-up', [200, 1], [fresh.status, (await waitForMail(`${P}-fresh-${T}@test.local`)).length])

  // ------------------------------------------------------------ confirming
  const ask = () => http(member.cookie, 'POST', '/api/auth/send-verification-email', { email: member.email, callbackURL: `${ORIGIN}/verified` })
  check('ask for your link', 200, (await ask()).status)
  const mail = await waitForMail(member.email)
  check('it arrives', [1, true], [mail.length, /Confirm your email/.test(mail[0]?.subject ?? '')])
  const link = linkIn(mail[0])
  const open = await fetch(link, { redirect: 'manual' })
  check('the link confirms and goes to /verified', [302, `${ORIGIN}/verified`], [open.status, open.headers.get('location')])
  check('…without signing in whoever opened it', false, open.headers.getSetCookie().some((c) => c.includes('session_token=') && !/max-age=0/i.test(c)))
  const again = await fetch(link, { redirect: 'manual' })
  check('a link works once', `${ORIGIN}/verified?error=LINK_USED`, again.headers.get('location'))
  check('…and says it works for an hour', true, /works once, for an hour/.test(mail[0].text))
  check('confirmed', true, (await query(`select email_verified from "user" where id = $1`, [member.id]))[0].email_verified)
  await sleep(300)
  check('open tabs are told', 1, seen.verified)
  check('posting works at once', true, (await post(memberSocket, relaxed.defaultChannelId)).success)
  check('the session says so', true, (await http(member.cookie, 'GET', '/api/auth/me')).json?.user?.emailVerified)

  const bad = await fetch(`${BASE}/api/auth/verify-email?token=nonsense&callbackURL=${encodeURIComponent(`${ORIGIN}/verified`)}`, { redirect: 'manual' })
  check('a bad link goes to /verified with an error', `${ORIGIN}/verified?error=INVALID_TOKEN`, bad.headers.get('location'))

  // Rate limit: three an hour per address.
  await clearResetLimits()
  const askOwner = () => http(owner.cookie, 'POST', '/api/auth/send-verification-email', { email: owner.email, callbackURL: `${ORIGIN}/verified` })
  const statuses = []
  for (let i = 0; i < 4; i++) statuses.push((await askOwner()).status)
  check('three links an hour, then no', [200, 200, 200, 429], statuses)
  await sleep(1000)
  check('only three sent', 3, (await inbox(owner.email)).length)

  // ------------------------------------------------------------ email off
  await emailOff()
  check('turning email off turns verification off', ['off', 'off'], [
    (await http(null, 'GET', '/api/instance')).json.instance.emailVerification,
    (await query(`select email_verification from instance_settings where id = 1`))[0].email_verification,
  ])
  check('unconfirmed accounts post again', true, (await post(ownerSocket, strict.defaultChannelId)).success)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  if (saved) await restoreEmail(saved)
  await query(`update instance_settings set email_verification = 'off' where id = 1`)
  await clearResetLimits()
  for (const u of users) {
    const owned = u.id ? await query(`select id from servers where owner_id = $1`, [u.id]) : []
    for (const s of owned) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    if (u.id) await deleteAccount(u)
  }
}
await finish()
