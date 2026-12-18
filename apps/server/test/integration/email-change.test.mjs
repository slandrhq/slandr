// Changing your email (5.2): needs working email and your password; the
// link goes to the new address and the change happens when it's opened;
// the old address is told. Runs against Mailpit and puts the email
// settings back after.
import {
  check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, connect, sleep, T, ORIGIN, PASSWORD,
  takeOverEmail, restoreEmail, waitForMail, inbox, clearResetLimits, cookieOf, setRank, emailOn } from './helpers.mjs'

const P = 'it-emailchange'
await cleanupLeftovers(P)
await clearResetLimits()

const linkIn = (mail) => mail?.text.match(/https?:\/\/\S+\/verify-email\?\S+/)?.[0]

let saved, socket
const users = []
try {
  saved = await takeOverEmail()
  await query(`update instance_settings set email_enabled = false where id = 1`)
  const admin = await signUp(P, 'admin', 'Change Admin'), me = await signUp(P, 'me', 'Change Me'), other = await signUp(P, 'other', 'Change Other')
  users.push(admin, me, other)
  await setRank(admin.id, 'admin')
  admin.cookie = cookieOf(await http(null, 'POST', '/api/auth/sign-in/email', { email: admin.email, password: PASSWORD }))
  const oldEmail = me.email, newEmail = `${P}-new-${T}@test.local`
  const change = (body) => http(me.cookie, 'POST', '/api/auth/change-email', { callbackURL: `${ORIGIN}/verified?changed=1`, ...body })

  check('not without email', 409, (await change({ newEmail, password: PASSWORD })).status)
  // Email on through Mailpit, written to the settings (the Email page's own checks are email.test.mjs and mail-path.test.mjs).
  await emailOn(`Slandr Test <no-reply-${T}@test.local>`)
  check('email on', true, (await http(null, 'GET', '/api/instance')).json.instance.emailEnabled)
  check('needs your password', 400, (await change({ newEmail })).status)
  const wrong = await change({ newEmail, password: 'not-my-password' })
  check('the right one', [400, "That isn't your current password."], [wrong.status, wrong.json?.message])
  check('signed out, no', 401, (await http(null, 'POST', '/api/auth/change-email', { newEmail: `${P}-else-${T}@test.local`, password: PASSWORD })).status)

  // An address someone else has: the same reply, nothing sent, nothing changed.
  const taken = await change({ newEmail: other.email, password: PASSWORD })
  await sleep(800)
  check('a taken address looks the same but sends nothing', [200, 0], [taken.status, (await inbox(other.email)).length])

  // Failed attempts count toward the limit on asking (three an hour per address).
  const limited = await change({ newEmail, password: 'not-my-password' })
  check('tries are limited too', 429, limited.status)
  await clearResetLimits()

  socket = await connect(me)
  const told = []
  socket.on('email:verified', (e) => told.push(e.email))
  const ok = await change({ newEmail, password: PASSWORD })
  check('asked', 200, ok.status)
  const mail = await waitForMail(newEmail)
  check('the link goes to the new address', [1, true], [mail.length, /Confirm your new email/.test(mail[0]?.subject ?? '')])
  check('nothing changed yet', oldEmail, (await query(`select email from "user" where id = $1`, [me.id]))[0].email)
  check('the old address has heard nothing yet', 0, (await inbox(oldEmail)).length)

  const open = await fetch(linkIn(mail[0]), { redirect: 'manual', headers: { Cookie: me.cookie } })
  check('the link goes to /verified', [302, `${ORIGIN}/verified?changed=1`], [open.status, open.headers.get('location')])
  const [row] = await query(`select email, email_verified from "user" where id = $1`, [me.id])
  check('changed and confirmed', [newEmail, true], [row.email, row.email_verified])
  const notice = await waitForMail(oldEmail)
  check('the old address is told', [1, true], [notice.length, /was changed/.test(notice[0]?.subject ?? '') && notice[0].text.includes(newEmail)])
  await sleep(300)
  check('open tabs are told', [newEmail], told)
  check('sign in with the new address', 200, (await http(null, 'POST', '/api/auth/sign-in/email', { email: newEmail, password: PASSWORD })).status)
  check('not the old one', 401, (await http(null, 'POST', '/api/auth/sign-in/email', { email: oldEmail, password: PASSWORD })).status)
  me.email = newEmail

  // An account whose address was confirmed already: the same, and its old address told once, not twice (Better Auth
  // tells it itself for such an account; for one never confirmed, lib/auth.ts confirmChangedEmail does: 0.10.0 K6)
  await query(`update "user" set email_verified = true where id = $1`, [other.id])
  await clearResetLimits()
  const otherOld = other.email, otherNew = `${P}-new2-${T}@test.local`
  const asked2 = await http(other.cookie, 'POST', '/api/auth/change-email', { callbackURL: `${ORIGIN}/verified?changed=1`, newEmail: otherNew, password: PASSWORD })
  const mail2 = await waitForMail(otherNew)
  const opened2 = await fetch(linkIn(mail2[0]), { redirect: 'manual', headers: { Cookie: other.cookie } })
  const [row2] = await query(`select email, email_verified from "user" where id = $1`, [other.id])
  await waitForMail(otherOld)
  await sleep(1000)
  const notices2 = (await inbox(otherOld)).filter((m) => /was changed/.test(m.subject ?? ''))
  check('a confirmed account: changed, still confirmed, the old address told once', [200, 302, otherNew, true, 1], [asked2.status, opened2.status, row2.email, row2.email_verified, notices2.length])
  other.email = otherNew
  check('the same link twice changes nothing more', `${ORIGIN}/verified?error=LINK_USED`, (await fetch(linkIn(mail2[0]), { redirect: 'manual' })).headers.get('location'))

  // The link opened without the page it comes back to (its callbackURL taken off, or empty), on an account never
  // confirmed: the same as the link as mailed, back to /verified (0.10.0 K6 fix round 1: Better Auth answered with JSON
  // and the address changed unconfirmed, the old address and open tabs never told)
  for (const [how, open] of [
    ['callbackURL taken off', (link) => { const u = new URL(link); u.searchParams.delete('callbackURL'); return u.toString() }],
    ['callbackURL empty', (link) => { const u = new URL(link); u.searchParams.set('callbackURL', ''); return u.toString() }],
  ]) {
    await clearResetLimits()
    const u = await signUp(P, `bare${users.length}`, `Change Bare ${users.length}`)
    users.push(u)
    const s = await connect(u)
    const heard = []
    s.on('email:verified', (e) => heard.push(e.email))
    const was = u.email, now = `${P}-moved${users.length}-${T}@test.local`
    await http(u.cookie, 'POST', '/api/auth/change-email', { callbackURL: `${ORIGIN}/verified?changed=1`, newEmail: now, password: PASSWORD })
    const link = open(linkIn((await waitForMail(now))[0]))
    const opened = await fetch(link, { redirect: 'manual' })
    const [r] = await query(`select email, email_verified from "user" where id = $1`, [u.id])
    await waitForMail(was)
    await sleep(500)
    s.disconnect()
    const told = (await inbox(was)).filter((m) => /was changed/.test(m.subject ?? '')).length
    check(`${how}: back to /verified, changed, confirmed, the old address told once, tabs told`,
      [302, `${ORIGIN}/verified`, now, true, 1, [now]], [opened.status, opened.headers.get('location'), r.email, r.email_verified, told, heard])
    u.email = now
    check(`${how}: the link works once`, `${ORIGIN}/verified?error=LINK_USED`, (await fetch(link, { redirect: 'manual' })).headers.get('location'))
  }
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  socket?.disconnect()
  if (saved) await restoreEmail(saved)
  await clearResetLimits()
  for (const u of users) await deleteAccount(u)
}
await finish()
