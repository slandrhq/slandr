// 0.10.0 (W1 N3): the account is emailed when its password is changed or reset, as when its 2FA is turned off; with
// the instance's email off nothing is sent and nothing fails.
import { check, finish, cleanupLeftovers, signUp, signIn, deleteAccount, http, takeOverEmail, restoreEmail, emailOn, emailOff, waitForMail, inbox, clearResetLimits, sleep, PASSWORD, ORIGIN, checkAnswer } from './helpers.mjs'

const P = 'it-pwn'
await cleanupLeftovers(P)
const users = []
const emailRow = await takeOverEmail()
const NEW = `${PASSWORD}-new`
try {
  await emailOn(`Slandr Test <no-reply-pwn-${Date.now()}@test.local>`)
  await clearResetLimits()
  const A = await signUp(P, 'a', 'Pwn Changer')
  users.push(A)
  const changed = await http(A.cookie, 'POST', '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: NEW })
  const started = Date.now()
  check('a new password from Profile: 200', 200, changed.status)
  const mail = await waitForMail(A.email, 1, 5000)
  const notice = mail.find((m) => /was changed/.test(m.subject))
  console.log(`  changed: ${mail.length} email(s) within ${Date.now() - started} ms: ${mail.map((m) => m.subject).join(' | ')}`)
  check('…and an email says so within 5 s', true, !!notice)
  check('…saying what to do if it wasn’t them', true, /Forgot password/.test(notice?.text ?? ''))
  A.password = NEW
  A.cookie = (await http(null, 'POST', '/api/auth/sign-in/email', { email: A.email, password: NEW })).setCookie.map((c) => c.split(';')[0]).join('; ')

  // A reset by its emailed link
  const B = await signUp(P, 'b', 'Pwn Resetter')
  users.push(B)
  await http(null, 'POST', '/api/auth/request-password-reset', { email: B.email, redirectTo: `${ORIGIN}/reset-password` }, await checkAnswer('reset'))
  const link = (await waitForMail(B.email, 1, 5000)).map((m) => m.text.match(/https?:\/\/\S+reset-password\?token=(\S+)/)?.[1]).find(Boolean)
  check('the reset link arrives', true, !!link)
  check('…and resets the password', 200, (await http(null, 'POST', '/api/auth/reset-password', { token: decodeURIComponent(link ?? ''), newPassword: PASSWORD })).status)
  const resetMail = await waitForMail(B.email, 2, 5000)
  check('…and an email says it was reset', true, resetMail.some((m) => /was reset/.test(m.subject)))
  B.cookie = (await signIn(B.email)).cookie

  // Email off: nothing sent, the change works
  await emailOff()
  const C = await signUp(P, 'c', 'Pwn Quiet')
  users.push(C)
  check('email off: a new password works', 200, (await http(C.cookie, 'POST', '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: NEW })).status)
  C.password = NEW
  await sleep(1500)
  check('…and nothing is sent', 0, (await inbox(C.email)).length)
  C.cookie = (await http(null, 'POST', '/api/auth/sign-in/email', { email: C.email, password: NEW })).setCookie.map((c) => c.split(';')[0]).join('; ')
} finally {
  await restoreEmail(emailRow)
  for (const u of users) {
    if (u.password && u.password !== PASSWORD) await http(u.cookie, 'POST', '/api/auth/delete-user', { password: u.password })
    else await deleteAccount(u)
  }
}
await finish()
