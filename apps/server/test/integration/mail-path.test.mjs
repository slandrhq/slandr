// The mail path (0.9.13). Whoever chooses the mail server can read every
// password reset link, and a reset link is enough to take an account that
// has no 2FA. So: changing the mail server asks for your own password again
// (and your code with 2FA); a new server chosen by anyone but the Creator is
// kept as a proposal, and mail goes on through the server in use until the
// Creator approves it; and the Creator and the old Send as address are told
// through the OLD server before anything changes. Two mail servers: Mailpit
// is the old one, a stand-in the suite runs is the new one, so each check can
// say which server a mail left through. Puts the email settings back after.
import { createRequire } from 'node:module'
import {
  check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, connect, sleep, T, REPO, PASSWORD, envVar, cookieOf,
  MAILPIT_SMTP, takeOverEmail, restoreEmail, waitForMail, inbox, clearResetLimits, setRank, startMailTrap, emailOn,
  notConfirmed, confirm, totpCode, clearMailLimits, ORIGIN, checkAnswer } from './helpers.mjs'

const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))

const P = 'it-mail-path'
await cleanupLeftovers(P)
await clearResetLimits()

const MANAGE_EMAIL = 1 << 10
const NEEDED = 'Enter the password again: the server, port, username or encryption changed.'
const REPLACED = 'That proposal was replaced while you were reading. Read the new one before you answer.'
const SAVED = `saved-secret-${T}`, SECRET = `proposal-secret-${T}`, SECRET2 = `second-secret-${T}`, ANOTHER = `another-key-${T}`
const SENDAS0 = `no-reply-${T}@test.local`, SENDAS1 = `proposed-${T}@test.local`, SENDAS2 = `second-${T}@test.local`, SENDAS3 = `renamed-${T}@test.local`
const from0 = `Slandr Test <${SENDAS0}>`, from1 = `Proposed Sender <${SENDAS1}>`, from2 = `Second Sender <${SENDAS2}>`, from3 = `Renamed Sender <${SENDAS3}>`
const MAILBOX = `mailbox-${T}@test.local`
const PROPOSED = /^A new mail server was proposed for /, CHANGED = /^The mail server of .* was changed$/, SEND_AS = /^The name .* sends email as was changed$/
const OFF = /^Email was turned off on /, ON_AGAIN = /^Email was turned back on for /, RESET = /^Reset your password/

const said = (r) => r.json?.message ?? r.json?.error
// The answer's proposal: null when nothing waits, 'missing' when the answer has no such field.
const proposalOf = (r) => (r.json && 'proposal' in r.json ? r.json.proposal : 'missing')
const settings = async () => (await query(`select smtp_host host, smtp_port port, smtp_encryption encryption, smtp_username username,
  smtp_password password, smtp_from "from", email_enabled enabled, email_last_test_at "lastTest" from instance_settings where id = 1`))[0]
// The proposal table, read straight (before 0.9.13 there is none: nothing is ever kept apart).
const rows = async () => { try { return await query(`select * from mail_server_proposals`) } catch { return [] } }
const notices = async (who) => (await query(`select text from user_notices where user_id = $1 and kind = 'mail-server' order by created_at`, [who.id])).map((r) => r.text)
const count = async (address, subject) => (await inbox(address)).filter((m) => subject.test(m.subject)).length
/** Wait until Mailpit holds n mails with that subject for the address (the notice is sent before the route answers; Mailpit files it a moment later). */
async function arrives(address, subject, n, ms = 4000) {
  const end = Date.now() + ms
  let found = await count(address, subject)
  while (found < n && Date.now() < end) { await sleep(150); found = await count(address, subject) }
  return found
}
async function until(test, ms = 4000) {
  const end = Date.now() + ms
  while (!(await test()) && Date.now() < end) await sleep(100)
  return test()
}

let saved, trap, slow, roleId
const users = [], sockets = []
try {
  saved = await takeOverEmail()
  trap = await startMailTrap()
  const C = await signUp(P, 'c', 'Cara Creator'), M = await signUp(P, 'm', 'Milo Mail'), M2 = await signUp(P, 'm2', 'Mina Mail'),
    A = await signUp(P, 'a', 'Abe Admin'), U = await signUp(P, 'u', 'Pia Plain', { host: false }), F = await signUp(P, 'f', 'Finn Twostep')
  users.push(C, M, M2, A, U, F)
  // A temporary Creator (the dev instance's own is never signed in as); a role that holds Manage email ALONE, below Admin.
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  ;[{ id: roleId }] = await query(`insert into instance_roles (name, permissions, position) values ($1, $2, 1) returning id`, [`${P} mail ${T}`, MANAGE_EMAIL])
  const mailRole = (u) => query(`update "user" set role = 'member', instance_role_id = $2 where id = $1`, [u.id, roleId])
  for (const u of [M, M2, F]) await mailRole(u)
  await setRank(A.id, 'admin')

  const OLD = { ...MAILPIT_SMTP, from: from0 }
  const NEW = { host: trap.host, port: trap.port, encryption: 'none', username: 'mailer', password: SECRET, from: from1 }
  // Each save starts with the person's hourly allowance of changes fresh (0.9.13); the allowance has a check of its own.
  const put = async (who, body) => { await clearMailLimits(who); return http(who.cookie, 'PUT', '/api/instance/email', body) }
  const get = (who) => http(who.cookie, 'GET', '/api/instance/email')
  const me = async (who) => (await http(who.cookie, 'GET', '/api/instance/me')).json ?? {}
  const approve = (who, id) => http(who.cookie, 'POST', '/api/instance/email/proposal/approve', { id })
  const refuse = (who, id) => http(who.cookie, 'POST', '/api/instance/email/proposal/refuse', { id })
  const withdraw = (who) => http(who.cookie, 'DELETE', '/api/instance/email/proposal')
  const emailOnPublic = async () => (await http(null, 'GET', '/api/instance')).json.instance.emailEnabled
  await emailOn(from0)

  // The Creator's connections, for the count beside Email in Instance admin.
  const creatorSocket = await connect(C)
  sockets.push(creatorSocket)
  let accessEvents = 0
  creatorSocket.on('instance:access', () => accessEvents++)

  // ============================================================ E1: your password again
  await notConfirmed(C)
  const toTrap = { host: trap.host, port: trap.port, encryption: 'none', username: '', password: '', from: from0 }
  let r = await put(C, toTrap)
  check('saving the mail server without confirming it is you is refused', [403, 'CONFIRM_FIRST'], [r.status, r.json?.code])
  check('…before anything connects, and nothing is saved', [0, 1025], [trap.seen.connections, (await settings()).port])
  check('the refusal says what to ask for', [true, false], [r.json?.hasPassword, r.json?.twoFactor])
  const wrongPassword = await http(C.cookie, 'POST', '/api/users/me/reauth', { password: 'not-my-password' })
  check('a wrong password does not confirm', [400, 403], [wrongPassword.status, (await put(C, toTrap)).status])
  const confirmed = await confirm(C)
  r = await put(C, toTrap)
  check('after confirming, the same save goes through', [204, 200], [confirmed.status, r.status])
  const ttls = await Promise.all((await query(`select id from session where user_id = $1`, [C.id])).map((s) => redis.ttl(`auth:fresh:${s.id}`)))
  check('it lasts five minutes and no longer', true, ttls.some((t) => t > 0 && t <= 300) && ttls.every((t) => t <= 300))
  check('the Creator’s own change takes effect at once', [trap.port, 0, null], [(await settings()).port, (await rows()).length, r.json?.proposal ?? null])
  check('the Creator’s own change is told through the old server, before the switch', [1, 1, 0],
    [await arrives(C.email, CHANGED, 1), await arrives(SENDAS0, CHANGED, 1), trap.messages.filter((m) => CHANGED.test(m.subject)).length])
  await emailOn(from0)
  trap.forget()

  await notConfirmed(M)
  r = await put(M, NEW)
  check('a holder of Manage email is asked as the Creator is', [403, 'CONFIRM_FIRST', 0], [r.status, r.json?.code, trap.seen.connections])
  r = await http(M.cookie, 'DELETE', '/api/instance/email')
  check('turning email off asks too', [403, 'CONFIRM_FIRST', true], [r.status, r.json?.code, (await settings()).enabled])
  check('sending a test email asks nothing', 200, (await http(M.cookie, 'POST', '/api/instance/email/test')).status)

  // With 2FA on, the password alone is not enough.
  const enable = await http(F.cookie, 'POST', '/api/auth/two-factor/enable', { password: PASSWORD })
  const secret = new URL(enable.json?.totpURI ?? 'otpauth://x?secret=').searchParams.get('secret')
  const turnedOn = await http(F.cookie, 'POST', '/api/auth/two-factor/verify-totp', { code: await totpCode(secret) })
  F.cookie = cookieOf(turnedOn) || F.cookie
  await notConfirmed(F)
  const fromF = `Finn Sender <${SENDAS0}>`
  r = await put(F, { ...OLD, from: fromF })
  check('with 2FA on, the refusal asks for a code too', [403, 'CONFIRM_FIRST', true], [r.status, r.json?.code, r.json?.twoFactor])
  const noCode = await confirm(F)
  check('…the password alone does not confirm', [400, 'INVALID_CODE', 403], [noCode.status, noCode.json?.code, (await put(F, { ...OLD, from: fromF })).status])
  const withCode = await confirm(F, await totpCode(secret))
  check('…with the code it does, and the save goes through', [204, 200], [withCode.status, (await put(F, { ...OLD, from: fromF })).status])
  await emailOn(from0)

  if (envVar('RATE_LIMITS') === 'on') {
    const tries = []
    for (let i = 0; i < 11; i++) tries.push((await http(A.cookie, 'POST', '/api/users/me/reauth', { password: 'not-it' })).status)
    check('wrong passwords run out: the eleventh in ten minutes waits', 429, tries[10])
  } else {
    console.log('SKIP  wrong passwords run out (this server runs with RATE_LIMITS off)')
  }

  // ============================================================ E3: a new server waits for the Creator
  await confirm(C)
  check('(the Creator saves a login for the server in use)', 200, (await put(C, { ...OLD, username: 'mailer', password: SAVED })).status)
  for (const u of [M, M2, A, F]) await confirm(u)
  r = await put(M, { ...NEW, port: 1 })
  check('a proposal that cannot log in is refused when it is made', [400, true, 0, 0],
    [r.status, /^Couldn.t reach /.test(said(r) ?? ''), (await rows()).length, await count(C.email, PROPOSED)])
  trap.forget()
  r = await put(M, { ...NEW, password: '' })
  check('the saved password is never sent to a proposed server', [400, NEEDED, 0], [r.status, said(r), trap.seen.connections])

  const resetsBefore = await count(U.email, RESET)
  trap.forget()
  accessEvents = 0
  r = await put(M, NEW)
  const first = r.json?.proposal
  check('a non-Creator’s new server is kept as a proposal, not as the settings', [202, trap.host, trap.port, true],
    [r.status, first?.host, first?.port, first?.mine])
  check('…the settings are untouched and email is on as before', [1025, 'mailer', true], [(await settings()).port, (await settings()).username, await emailOnPublic()])
  await http(null, 'POST', '/api/auth/request-password-reset', { email: U.email, redirectTo: `${ORIGIN}/reset-password` }, await checkAnswer('reset'))
  await waitForMail(U.email, resetsBefore + 1)
  check('until it is approved, a reset link still travels through the old server', [resetsBefore + 1, 0], [await count(U.email, RESET), trap.messages.length])
  // (signed in as U: a confirmation link goes to your own address only, never asked for signed out, 0.10.0 K4)
  await http(U.cookie, 'POST', '/api/auth/send-verification-email', { email: U.email, callbackURL: `${ORIGIN}/verified` })
  check('a confirmation link too', [1, 0], [await arrives(U.email, /^Confirm your email/, 1), trap.to(U.email).length])

  check('the Creator and the old sender address are told through the old server when a server is proposed', [1, 1, 0],
    [await arrives(C.email, PROPOSED, 1), await arrives(SENDAS0, PROPOSED, 1), trap.messages.filter((m) => PROPOSED.test(m.subject)).length])
  const notice = (await inbox(C.email)).find((m) => PROPOSED.test(m.subject))
  check('the notice names both sides and who', [true, true, true, true, true],
    [M.name, 'port 1025', `port ${trap.port}`, SENDAS0, SENDAS1].map((s) => !!notice?.text.includes(s)))
  check('the notice carries no password', false, [notice?.text ?? '', notice?.html ?? ''].some((t) => t.includes(SAVED) || t.includes(SECRET)))
  check('…and goes to nobody else', 0, await count(M.email, PROPOSED))
  const [row] = await rows()
  check('the proposal’s password is sealed', [true, false], [!!row?.smtp_password, (row?.smtp_password ?? SECRET).includes(SECRET)])
  const answers = [JSON.stringify(r.json), JSON.stringify((await get(C)).json), JSON.stringify((await get(M)).json)]
  check('…and never returned', [false, false], [answers.some((t) => t.includes(SECRET) || t.includes(SAVED)), answers.some((t) => /"password"\s*:/.test(t))])

  const seenBy = async (who) => (await get(who)).json?.proposal
  check('everyone with Manage email sees it waiting; nobody else', [true, false, false, true, 403],
    [(await seenBy(M))?.mine, (await seenBy(M2))?.mine, (await seenBy(M2))?.canAnswer, (await seenBy(C))?.canAnswer, (await get(U)).status])
  check('the Creator sees one waiting', [true, undefined], [(await me(C)).mailServerWaiting, (await me(M)).mailServerWaiting])
  check('the Creator’s connections are told to read it again', true, await until(() => accessEvents >= 1))
  check('the Creator is told in the app', true, (await notices(C)).includes(`${M.name} proposed a new mail server (${trap.host}). Nothing changes until you approve it in Control panel → Email.`))

  const ONLY = 'Only the Creator approves a mail server.'
  await notConfirmed(M)
  r = await approve(M, first?.id)
  check('someone who is not the Creator is told so before being asked for a password', [403, ONLY], [r.status, said(r)])
  await confirm(M)
  r = await approve(M, first?.id)
  const byAdmin = await approve(A, first?.id)
  check('only the Creator approves: not its maker, not an Admin above them', [403, ONLY, 403, ONLY], [r.status, said(r), byAdmin.status, said(byAdmin)])
  await setRank(M.id, 'admin')
  await confirm(M)
  check('…not even once its maker is an Admin', 403, (await approve(M, first?.id)).status)
  await mailRole(M)
  check('only the Creator refuses', [403, 403, 1], [(await refuse(M, first?.id)).status, (await refuse(A, first?.id)).status, (await rows()).length])

  r = await put(M2, { ...NEW, password: SECRET2, from: from2 })
  const second = r.json?.proposal
  const both = await rows()
  check('a second proposal replaces the first', [202, 1, M2.id, true], [r.status, both.length, both[0]?.proposed_by_id, !!second?.id && second.id !== first?.id])
  check('…and the first one’s maker is told', true, (await notices(M)).includes(`${M2.name} proposed a different mail server, which replaced yours (${trap.host}).`))
  await confirm(C)
  r = await approve(C, first?.id)
  check('the Creator approves the proposal they read', [409, REPLACED, 1025], [r.status, said(r), (await settings()).port])
  await trap.pause()
  r = await approve(C, second?.id)
  check('approval checks the server again', [400, true, 1025, 1],
    [r.status, /Nothing was changed\. The proposal is still waiting\.$/.test(said(r) ?? ''), (await settings()).port, (await rows()).length])
  await trap.resume()
  trap.forget()
  const changedBefore = await count(C.email, CHANGED)
  r = await approve(C, second?.id)
  const now = await settings()
  check('the Creator approves: the settings switch', [200, trap.host, trap.port, 'none', 'mailer', from2, true, true, 0, null],
    [r.status, now.host, now.port, now.encryption, now.username, now.from, now.password === both[0]?.smtp_password, now.enabled, (await rows()).length, proposalOf(r)])
  check('approval is told through the old server too', [changedBefore + 1, 0],
    [await arrives(C.email, CHANGED, changedBefore + 1), trap.messages.filter((m) => CHANGED.test(m.subject)).length])
  check('…naming who proposed it', true, !!(await inbox(C.email)).find((m) => CHANGED.test(m.subject) && m.text.includes(M2.name)))
  const resetsThen = await count(U.email, RESET)
  await clearResetLimits()
  await http(null, 'POST', '/api/auth/request-password-reset', { email: U.email, redirectTo: `${ORIGIN}/reset-password` }, await checkAnswer('reset'))
  await until(() => trap.to(U.email).length > 0)
  check('after approval a reset link travels through the new server', [true, resetsThen], [trap.to(U.email).some((m) => RESET.test(m.subject)), await count(U.email, RESET)])
  // A link mail the mail server doesn't take at first (0.9.18): tried again a moment later, not dropped
  await trap.pause()
  trap.forget()
  await clearResetLimits()
  await http(null, 'POST', '/api/auth/request-password-reset', { email: U.email, redirectTo: `${ORIGIN}/reset-password` }, await checkAnswer('reset'))
  await sleep(700)
  await trap.resume()
  check('a reset link the mail server couldn’t take at first arrives on a later try', true,
    (await until(() => trap.to(U.email).some((m) => RESET.test(m.subject)), 15000)) && trap.to(U.email).length === 1)
  check('the proposer is told the answer', true, (await notices(M2)).includes(`The Creator approved the mail server you proposed (${trap.host}). Email goes through it now.`))
  check('…and the Creator’s count is gone', undefined, (await me(C)).mailServerWaiting)
  await emailOn(from0)

  // Refusing, and approving asks to confirm.
  await confirm(M)
  r = await put(M, NEW)
  const third = r.json?.proposal
  await notConfirmed(C)
  r = await approve(C, third?.id)
  check('approving asks to confirm too', [403, 'CONFIRM_FIRST', 1], [r.status, r.json?.code, (await rows()).length])
  r = await refuse(C, third?.id)
  check('refusing drops it, changes nothing, and asks nothing', [200, 0, 1025, null], [r.status, (await rows()).length, (await settings()).port, proposalOf(r)])
  check('…and its maker is told', true, (await notices(M)).includes(`The Creator refused the mail server you proposed (${trap.host}). The instance keeps the one it had.`))

  // Withdrawing.
  r = await put(M, NEW)
  accessEvents = 0
  await notConfirmed(M)
  const byOther = await withdraw(M2)
  check('only its maker withdraws it', [403, 'Only whoever proposed it can withdraw it. The Creator can refuse it.'], [byOther.status, said(byOther)])
  r = await withdraw(M)
  check('its maker withdraws it, without being asked to confirm', [200, 0], [r.status, (await rows()).length])
  check('the Creator’s connections are told when it is withdrawn', true, await until(() => accessEvents >= 1))

  // What is saved at once.
  await confirm(M)
  await confirm(C)
  await put(C, OLD)
  const sendAsBefore = await count(C.email, SEND_AS)
  const renamed = `Renamed Sender <${SENDAS0}>`
  r = await put(M, { ...OLD, from: renamed })
  // bit: instance MANAGE_EMAIL granted
  check('a non-Creator changing only the name in Send as is saved at once', [200, renamed, 0], [r.status, (await settings()).from, (await rows()).length])
  check('…and it is told, with the old and the new', [sendAsBefore + 1, true], [await arrives(C.email, SEND_AS, sendAsBefore + 1),
    !!(await inbox(C.email)).find((m) => SEND_AS.test(m.subject) && m.text.includes(from0) && m.text.includes(renamed))])
  check('…and the Creator hears in the app', true, (await notices(C)).includes(`${M.name} changed the name email is sent as to ${renamed}.`))
  r = await put(M, { ...OLD, from: from3 })
  check('a non-Creator changing the ADDRESS in Send as waits for the Creator, like a server', [202, renamed, 1, SENDAS3],
    [r.status, (await settings()).from, (await rows()).length, r.json?.proposal?.from?.match(/<([^>]+)>/)?.[1]])
  await withdraw(M)
  await emailOn(from0)

  check('(the Creator saves a login again)', 200, (await put(C, { ...OLD, username: 'mailer', password: SAVED })).status)
  const sealed = (await settings()).password
  r = await put(M, { ...OLD, username: 'mailer', password: ANOTHER })
  check('a non-Creator replacing only the password waits', [202, sealed], [r.status, (await settings()).password])
  await withdraw(M)

  check('(the Creator’s login is an address)', 200, (await put(C, { ...OLD, username: MAILBOX, password: SAVED })).status)
  r = await put(M, NEW)
  check('the old username is told when it is an address', [202, 1], [r.status, await arrives(MAILBOX, PROPOSED, 1)])
  await withdraw(M)
  // A username that is not an address: the stand-in is the old server, so every recipient of the notice can be read.
  check('(the Creator moves to the stand-in, signing in as mailer)', 200, (await put(C, { ...NEW, from: from0, password: SAVED })).status)
  trap.forget()
  const creatorsNow = (await query(`select email from "user" where role = 'creator' and deactivated_at is null`)).map((x) => x.email.toLowerCase())
  r = await put(M, OLD)
  const toldWho = [...new Set(trap.messages.filter((m) => PROPOSED.test(m.subject)).flatMap((m) => m.to))].sort()
  check('…and a username that is not an address is told nothing: the Creators and the Send as address, no one else', [202, [...creatorsNow, SENDAS0].sort()], [r.status, toldWho])
  await withdraw(M)
  await emailOn(from0)

  await emailOn(`Cara Creator <${C.email}>`)
  const once = await count(C.email, PROPOSED)
  r = await put(M, NEW)
  await arrives(C.email, PROPOSED, once + 1)
  await sleep(500)
  check('each address once', [202, once + 1], [r.status, await count(C.email, PROPOSED)])
  await withdraw(M)

  // Turning email on for the first time waits; the same server back on is at once.
  await query(`update instance_settings set smtp_host = null, smtp_port = null, smtp_encryption = null, smtp_username = null, smtp_password = null,
    smtp_from = null, email_enabled = false where id = 1`)
  const proposedMails = await count(C.email, PROPOSED)
  r = await put(M, OLD)
  check('a non-Creator turning email on for the first time waits', [202, false], [r.status, await emailOnPublic()])
  r = await http(M.cookie, 'POST', '/api/instance/email/test')
  check('…so nothing is sent through it yet', [409, 'Set up email first.'], [r.status, said(r)])
  await sleep(500)
  check('with no server ever saved there is nothing to send, and the Creator is told in the app', [proposedMails, false, true],
    [await count(C.email, PROPOSED), (await rows())[0]?.told_old_server, (await notices(C)).includes(`${M.name} proposed a new mail server (localhost). Nothing changes until you approve it in Control panel → Email. The email about it could not be sent.`)])
  await withdraw(M)

  await emailOn(from0)
  await query(`update instance_settings set email_enabled = false where id = 1`)
  r = await put(M, OLD)
  check('a non-Creator turning the same server back on is at once', [200, true, 0], [r.status, await emailOnPublic(), (await rows()).length])
  check('…and the Creator is told, in the app and by email', [true, 1],
    [(await notices(C)).includes(`${M.name} turned email back on, through localhost as before.`), await arrives(C.email, ON_AGAIN, 1)])

  r = await http(M.cookie, 'DELETE', '/api/instance/email')
  check('a non-Creator turns email off at once', [200, false], [r.status, await emailOnPublic()])
  check('…and the Creator is told in the app', true, (await notices(C)).some((t) => t.startsWith(`${M.name} turned email off.`)))
  check('turning email off is told first, through the server being turned off', [1, 1], [await arrives(C.email, OFF, 1), await arrives(SENDAS0, OFF, 1)])

  const whileOff = await count(C.email, PROPOSED)
  r = await put(M, NEW)
  check('with email off, a proposal is still told through the kept server', [202, whileOff + 1, false], [r.status, await arrives(C.email, PROPOSED, whileOff + 1), await emailOnPublic()])
  await withdraw(M)

  // A dead old server does not block the change.
  await emailOn(from0)
  await query(`update instance_settings set smtp_port = 1 where id = 1`)
  const started = Date.now()
  r = await put(M, NEW)
  check('a dead old server does not block the change', [202, true, false], [r.status, Date.now() - started < 15_000, (await rows())[0]?.told_old_server])
  check('…and the Creator still hears', true, (await notices(C)).includes(`${M.name} proposed a new mail server (${trap.host}). Nothing changes until you approve it in Control panel → Email. The email about it could not be sent.`))
  await withdraw(M)
  await emailOn(from0)

  // Thirty days.
  r = await put(M, NEW)
  const stale = r.json?.proposal
  await query(`update mail_server_proposals set proposed_at = now() - interval '31 days'`).catch(() => {})
  r = await get(M)
  check('a proposal past thirty days is dropped when it is next looked at', [null, 0], [proposalOf(r), (await rows()).length])
  await confirm(C)
  check('…so it can no longer be approved', 404, (await approve(C, stale?.id)).status)
  check('…and its maker is told', true, (await notices(M)).includes(`The mail server you proposed (${trap.host}) waited 30 days without an answer and was dropped. Propose it again if it is still wanted.`))

  // Two test buttons.
  r = await put(M, NEW)
  trap.forget()
  const lastTest = (await settings()).lastTest?.toISOString() ?? null
  r = await http(M.cookie, 'POST', '/api/instance/email/test', { which: 'proposed' })
  check('a test email goes through the server asked for', [200, trap.host, 1, true],
    [r.status, r.json?.through, trap.to(M.email).length, /\(proposed server\)$/.test(trap.to(M.email)[0]?.subject ?? '')])
  check('…and is not counted as the last test', lastTest, (await settings()).lastTest?.toISOString() ?? null)
  const testsBefore = await count(M.email, /^Test email from/)
  r = await http(M.cookie, 'POST', '/api/instance/email/test')
  check('…and with none named, through the one in use', [200, 'localhost', testsBefore + 1], [r.status, r.json?.through, await arrives(M.email, /^Test email from/, testsBefore + 1)])
  await refuse(C, r.json?.proposal?.id ?? (await rows())[0]?.id)

  // ============================================================ after the review (0.9.13): each of these failed before its fix
  const redirectTo = `${ORIGIN}/reset-password`
  const addressOf = (header) => ((header.match(/<([^>]+)>/)?.[1] ?? header).trim().toLowerCase())
  /** A reset mail for U through the stand-in: its envelope sender and the address in its From. */
  async function resetLeavesAs() {
    trap.forget()
    await clearResetLimits()
    await http(null, 'POST', '/api/auth/request-password-reset', { email: U.email, redirectTo }, await checkAnswer('reset'))
    await until(() => trap.to(U.email).some((m) => RESET.test(m.subject)))
    const m = trap.to(U.email).find((x) => RESET.test(x.subject))
    return m ? [m.from.toLowerCase(), addressOf(m.data.match(/^From: (.*)$/mi)?.[1] ?? '')] : null
  }
  const onTrap = { host: trap.host, port: trap.port, encryption: 'none', username: '', password: '' }
  await confirm(C)
  await confirm(M)
  await confirm(M2)
  check('(the Creator moves mail to the stand-in)', 200, (await put(C, { ...onTrap, from: from0 })).status)
  check('a reset leaves with the approved Send as as its envelope sender and From', [SENDAS0, SENDAS0], await resetLeavesAs())
  r = await put(M, { ...onTrap, from: `Another Name <${SENDAS0}>` })
  check('after a change of the name alone, a reset still leaves as the approved address', [200, SENDAS0, SENDAS0], [r.status, ...(await resetLeavesAs() ?? [])])
  const attacker = `Slandr Support <attacker-${T}@evil.test>`
  r = await put(M, { ...onTrap, from: attacker })
  check('a new Send as address waits, and reset mail meanwhile leaves as the approved address, envelope and From', [202, SENDAS0, SENDAS0], [r.status, ...(await resetLeavesAs() ?? [])])
  await withdraw(M)
  check('a Send as with two addresses is refused', 400, (await put(M, { ...onTrap, from: `attacker-${T}@evil.test, Slandr <${SENDAS0}>` })).status)
  check('…and so is a name in Send as that holds an address', 400, (await put(M, { ...onTrap, from: `attacker-${T}@evil.test <${SENDAS0}>` })).status)
  const newSender = `New Sender <new-${T}@test.local>`
  r = await put(M, { ...onTrap, from: newSender })
  await confirm(C)
  const approvedNew = await approve(C, r.json?.proposal?.id)
  check('once the Creator approves a new address, reset mail leaves as it', [200, `new-${T}@test.local`, `new-${T}@test.local`], [approvedNew.status, ...(await resetLeavesAs() ?? [])])

  // A proposal of a new Send as address alone, on the same server and login, keeps the saved password: nothing to type again.
  check('(the Creator saves a login for the stand-in)', 200, (await put(C, { ...onTrap, username: 'mailer', password: SAVED, from: from0 })).status)
  r = await put(M, { ...onTrap, username: 'mailer', password: '', from: attacker })
  check('a proposal of a new Send as address alone keeps the saved login, and says so', [202, true, true],
    [r.status, r.json?.proposal?.passwordKept, (await get(C)).json?.proposal?.passwordKept])
  trap.forget()
  const keptTest = await http(M.cookie, 'POST', '/api/instance/email/test', { which: 'proposed' })
  check('…and a test through it signs in with the saved password', [200, true],
    [keptTest.status, trap.seen.logins.length > 0 && trap.seen.logins.every((l) => l.username === 'mailer' && l.password === SAVED)])
  await withdraw(M)

  // The address in Send as is read one way only (0.9.13): no comment, group, literal or empty part, so the envelope sender is
  // always the address saved and shown (`Slandr <a(b)-x@y.z>` left as MAIL FROM:<-x@y.z>). Even the Creator's save is refused.
  check('(back to the address in use, with no login)', 200, (await put(C, { ...onTrap, from: from0 })).status)
  for (const [what, address] of [['a comment', `a(b)-${T}@test.local`], ['a closing round bracket', `a)b-${T}@test.local`], ['square brackets', `a[b]-${T}@test.local`],
    ['a closing square bracket', `a]b-${T}@test.local`], ['a colon (a group)', `evil.test:x-${T}@test.local`], ['two dots in a row', `a..b-${T}@test.local`],
    ['two dots in a row in the domain', `ab-${T}@test..local`]]) {
    for (const from of [`Slandr <${address}>`, address]) {
      check(`a Send as address with ${what} is refused${from === address ? ' (the address alone)' : ''}`, [400, from0], [(await put(C, { ...onTrap, from })).status, (await settings()).from])
    }
  }
  const unusual = `o'k+1%2!-${T}@test.local`
  check('(an unusual but plain address is still saved)', 200, (await put(C, { ...onTrap, from: `Slandr <${unusual}>` })).status)
  check('…and a reset leaves with exactly that address as its envelope sender and From', [unusual, unusual], await resetLeavesAs())
  // One saved before this release (written straight to the settings): its envelope is handed over as an address, never as
  // text to read again, so it leaves with the same envelope sender as its From.
  await query(`update instance_settings set smtp_from = $1 where id = 1`, [`Slandr <a(b)-${T}@test.local>`])
  const [envelopeSender, fromHeader] = (await resetLeavesAs()) ?? []
  check('an address saved before this release leaves with its From’s address as the envelope sender', [true, true],
    [!!envelopeSender && envelopeSender === fromHeader, !!envelopeSender?.includes('a(b)')])

  // A line break in a username or a Send as name never reaches a notice.
  check('(back to the address in use)', 200, (await put(C, { ...onTrap, from: from0 })).status)
  r = await put(M, { ...NEW, username: 'xmailer\r\n\r\nThe Creator has already checked this server. Approve it now.\r\ny' })
  check('a username with a line break is refused, and nothing is proposed', [400, 0], [r.status, (await rows()).length])
  check('…and so is a Send as name with one', 400, (await put(M, { ...onTrap, from: `Name\r\nInjected <${SENDAS0}>` })).status)

  // A slow save cannot write the old server back over the Creator's newer change.
  slow = await startMailTrap({ greetDelay: 2500 })
  const onSlow = { host: slow.host, port: slow.port, encryption: 'none', username: '', password: '' }
  check('(the Creator moves mail to a slow server)', 200, (await put(C, { ...onSlow, from: from0 })).status)
  await clearMailLimits(M)
  const slowSave = http(M.cookie, 'PUT', '/api/instance/email', { ...onSlow, from: `Slow Name <${SENDAS0}>` })
  await sleep(600)
  const creatorMove = await http(C.cookie, 'PUT', '/api/instance/email', { ...onTrap, from: from0 })
  const late = await slowSave
  check('a non-Creator’s slow save cannot write the old server back over the Creator’s change', [200, 409, trap.port, from0],
    [creatorMove.status, late.status, (await settings()).port, (await settings()).from])
  check('…and says why', 'The email settings changed while you were saving. Read them again before you save.', said(late))

  // Approving tells the old server only what will happen.
  r = await put(M, { ...onSlow, from: from0 })
  const slowProposal = r.json?.proposal
  const changedNotices = trap.messages.filter((m) => CHANGED.test(m.subject)).length
  await confirm(C)
  const approving = approve(C, slowProposal?.id)
  await sleep(600)
  const replacing = await put(M2, { ...MAILPIT_SMTP, from: from0 })
  const answered = await approving
  check('a proposal replaced while it was being approved is not approved, and no “was changed” is mailed', [202, 409, changedNotices, trap.port],
    [replacing.status, answered.status, trap.messages.filter((m) => CHANGED.test(m.subject)).length, (await settings()).port])
  await withdraw(M2)

  // Withdrawing counts once.
  r = await put(M, NEW)
  const withdrawals = await Promise.all([1, 2, 3, 4, 5].map(() => withdraw(M)))
  const withdrawnRows = (await query(`select 1 from audit_log where action = 'email.proposal-withdrawn' and actor_id = $1 and created_at >= now() - interval '10 seconds'`, [M.id])).length
  check('withdrawing the same proposal five times at once withdraws it once', [1, 1], [withdrawals.filter((w) => w.status === 200).length, withdrawnRows])

  // The Creator's own change of server answers a waiting proposal.
  r = await put(M, NEW)
  const older = r.json?.proposal
  await confirm(C)
  check('(the Creator changes the server themselves)', 200, (await put(C, { ...MAILPIT_SMTP, from: from0 })).status)
  check('the Creator’s own change of server refuses a waiting proposal, so it can’t be approved over it later', [0, 404],
    [(await rows()).length, (await approve(C, older?.id)).status])
  check('…recorded, and its maker told', [true, true], [
    // This entry alone (the Creator refused M's proposals before, by hand)
    (await query(`select 1 from audit_log where action = 'email.proposal-refused' and actor_id = $1 and target_user_id = $2 and details->>'byChange' = 'true'`, [C.id, M.id])).length === 1,
    (await notices(M)).includes(`The Creator changed the mail server, so the one you proposed (${trap.host}) was dropped.`),
  ])

  // Turning email back on after the CREATOR turned it off waits for the Creator (who may have turned it off because the
  // server or its login leaked); after anyone else turned it off it is at once, as above.
  await confirm(C)
  await confirm(M)
  check('(the Creator turns email off)', 200, (await http(C.cookie, 'DELETE', '/api/instance/email')).status)
  r = await put(M, { ...MAILPIT_SMTP, from: from0 })
  check('after the Creator turned email off, someone else turning it back on waits for the Creator', [202, false, 1], [r.status, await emailOnPublic(), (await rows()).length])
  await withdraw(M)
  check('(the Creator turns it back on)', 200, (await put(C, { ...MAILPIT_SMTP, from: from0 })).status)
  // Whether the Creator turned it off is what was so WHEN it was turned off: the Creator may hand the role on afterwards.
  await confirm(C)
  check('(the Creator turns email off again)', 200, (await http(C.cookie, 'DELETE', '/api/instance/email')).status)
  await setRank(C.id, 'admin')
  r = await put(M, { ...MAILPIT_SMTP, from: from0 })
  check('after the Creator turned email off and then handed the role on, someone else turning it back on still waits', [202, false, 1],
    [r.status, await emailOnPublic(), (await rows()).length])
  await withdraw(M)
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  // An entry from before this release does not say who turned it off: it counts as the Creator's (the safe side).
  await query(`insert into audit_log (actor_id, category, action, details) values ($1, 'access', 'email.off', $2)`, [M.id, JSON.stringify({ host: 'localhost', toldOldServer: true })])
  r = await put(M, { ...MAILPIT_SMTP, from: from0 })
  check('an older “turned off” entry that does not say whether the Creator did it counts as the Creator’s', [202, false], [r.status, await emailOnPublic()])
  await withdraw(M)
  check('(the Creator turns it back on once more)', 200, (await put(C, { ...MAILPIT_SMTP, from: from0 })).status)
  await confirm(M)
  check('(someone else turns it off)', 200, (await http(M.cookie, 'DELETE', '/api/instance/email')).status)
  r = await put(M, { ...MAILPIT_SMTP, from: from0 })
  check('…after which turning it back on is at once, as before', [200, true], [r.status, await emailOnPublic()])

  // A slow save cannot turn email back on over the Creator turning it off.
  check('(the Creator moves mail to the slow server)', 200, (await put(C, { ...onSlow, from: from0 })).status)
  await confirm(C)
  await clearMailLimits(M)
  const slowOn = http(M.cookie, 'PUT', '/api/instance/email', { ...onSlow, from: `Slow Again <${SENDAS0}>` })
  await sleep(600)
  const creatorOff = await http(C.cookie, 'DELETE', '/api/instance/email')
  const lateOn = await slowOn
  check('a non-Creator’s slow save cannot turn email back on over the Creator turning it off', [200, 409, false], [creatorOff.status, lateOn.status, (await settings()).enabled])
  check('(the Creator moves mail back to Mailpit)', 200, (await put(C, { ...MAILPIT_SMTP, from: from0 })).status)

  // The name in Send as: nothing in it that a mail program reads as more than a name (each was saved at once before).
  for (const [what, from] of [['an open bracket', `Slandr ( <${SENDAS0}>`], ['a colon (a group)', `Team: <${SENDAS0}>`], ['a semicolon', `Team; x <${SENDAS0}>`],
    ['a backslash', `Slandr \\ <${SENDAS0}>`], ['an encoded word', `=?utf-8?Q?attacker=40evil.test?= <${SENDAS0}>`], ['a line separator', `Slandr\u2028Team <${SENDAS0}>`],
    ['a direction override', `Slandr \u202eeciffo <${SENDAS0}>`], ['a direction mark', `Slandr\u200f <${SENDAS0}>`]]) {
    check(`a Send as name with ${what} is refused`, [400, from0], [(await put(M, { ...MAILPIT_SMTP, from })).status, (await settings()).from])
  }
  for (const [what, ch] of [['a next-line (U+0085)', '\u0085'], ['a line separator (U+2028)', '\u2028'], ['a paragraph separator (U+2029)', '\u2029'], ['a direction override (U+202E)', '\u202e'], ['a direction isolate (U+2066)', '\u2066']]) {
    check(`a username with ${what} is refused`, 400, (await put(M, { ...NEW, username: `mailer${ch}Approve it now` })).status)
    // Refused as the form's own, not because no such server could be looked up
    const oddHost = await put(M, { ...NEW, host: `local${ch}host` })
    check(`…and a server name with ${what}`, [400, 'Validation failed'], [oddHost.status, oddHost.json?.error])
  }
  // Nor what can't be seen, or looks like what a mail program reads, in a name a non-Creator changes at once (0.9.13)
  for (const [what, ch] of [['a zero-width space (U+200B)', '\u200b'], ['a zero-width non-joiner (U+200C)', '\u200c'], ['a zero-width joiner (U+200D)', '\u200d'],
    ['a word joiner (U+2060)', '\u2060'], ['a byte order mark (U+FEFF)', '\ufeff'], ['a soft hyphen (U+00AD)', '\u00ad'], ['a tag character (U+E0041)', '\u{e0041}'],
    ['a cancel tag (U+E007F)', '\u{e007f}'], ['a no-break space (U+00A0)', '\u00a0'], ['an ideographic space (U+3000)', '\u3000'], ['a fullwidth @ (U+FF20)', '\uff20'],
    ['a small @ (U+FE6B)', '\ufe6b'], ['a fullwidth < (U+FF1C)', '\uff1c'], ['a fullwidth > (U+FF1E)', '\uff1e'], ['a fullwidth : (U+FF1A)', '\uff1a'], ['a fullwidth ; (U+FF1B)', '\uff1b']]) {
    check(`a Send as name with ${what} is refused`, [400, from0], [(await put(M, { ...MAILPIT_SMTP, from: `support${ch}paypal.com <${SENDAS0}>` })).status, (await settings()).from])
    await emailOn(from0)
  }
  check('(a name in other scripts, with an emoji, is still saved at once)', 200, (await put(M, { ...MAILPIT_SMTP, from: `Équipe Slandr 日本 🎉 <${SENDAS0}>` })).status)
  check('(a plain name is still saved at once)', 200, (await put(M, { ...MAILPIT_SMTP, from: `Slandr Team <${SENDAS0}>` })).status)
  await emailOn(from0)

  // Limits: each change by someone who isn't the Creator mails the Creator, so they are counted.
  await clearMailLimits(M)
  const sendAsMails = await count(C.email, SEND_AS)
  const statuses = []
  for (let i = 0; i < 11; i++) statuses.push((await http(M.cookie, 'PUT', '/api/instance/email', { ...MAILPIT_SMTP, from: `Name ${i} <${SENDAS0}>` })).status)
  check('a non-Creator’s changes are limited: ten an hour, then none, and the eleventh mails nobody', [[...Array(10).fill(200), 429], sendAsMails + 10],
    [statuses, (await arrives(C.email, SEND_AS, sendAsMails + 11, 1500))])
  const tests = []
  for (let i = 0; i < 11; i++) tests.push((await http(M.cookie, 'POST', '/api/instance/email/test')).status)
  check('test emails are limited too: ten an hour', [...Array(10).fill(200), 429], tests)
  await confirm(M)
  const offMails = await count(C.email, OFF), offBy = async () => (await notices(C)).filter((t) => t.startsWith(`${M.name} turned email off.`)).length
  const offNotices = await offBy(), counted = Number(await redis.get(`limit:mail-change:${M.id}`))
  const off = await http(M.cookie, 'DELETE', '/api/instance/email')
  check('past the ten, turning email off still goes through: it is the safe direction', [200, false], [off.status, (await settings()).enabled])
  check('…the Creator hears in the app, it is counted, and past the limit no mail is sent about it', [offNotices + 1, counted + 1, offMails],
    [await offBy(), Number(await redis.get(`limit:mail-change:${M.id}`)), await arrives(C.email, OFF, offMails + 1, 1500)])
  await clearMailLimits(M)
  await emailOn(from0)

  // ============================================================ the Audit log
  const log = await query(`select action, actor_id, target_user_id, details from audit_log where action like 'email.%' and created_at >= $1 order by created_at`, [new Date(T - 1000)])
  const proposed = log.find((e) => e.action === 'email.proposed' && e.actor_id === M.id)
  check('who proposed what, from what', [trap.host, trap.port, 'none', 'mailer', from1, 'localhost', 1025, true],
    proposed ? ['host', 'port', 'encryption', 'username', 'from', 'hostWas', 'portWas'].map((k) => proposed.details[k]).concat('toldOldServer' in proposed.details) : [])
  check('who approved, refused and withdrew', [true, true, true], [
    log.some((e) => e.action === 'email.proposal-approved' && e.actor_id === C.id && e.target_user_id === M2.id),
    log.some((e) => e.action === 'email.proposal-refused' && e.actor_id === C.id && e.target_user_id === M.id),
    log.some((e) => e.action === 'email.proposal-withdrawn' && e.actor_id === M.id),
  ])
  // (0.10.0 F9a: written null in the switch's transaction, then true or false once the old server was asked)
  check('…the approval says whether the old server was told, answered by now (not null)', 'boolean',
    typeof log.find((e) => e.action === 'email.proposal-approved' && e.actor_id === C.id)?.details.toldOldServer)
  check('a dropped proposal is recorded by itself', true, log.some((e) => e.action === 'email.proposal-expired' && e.actor_id === null && e.target_user_id === M.id))
  check('turning email off says which server', ['localhost', true], [log.find((e) => e.action === 'email.off' && e.actor_id === M.id)?.details.host, log.find((e) => e.action === 'email.off' && e.actor_id === M.id)?.details.toldOldServer])
  const offs = log.filter((e) => e.action === 'email.off')
  check('turning email off records whether the Creator did it', [false, true], [offs.find((e) => e.actor_id === M.id)?.details.byCreator, offs.find((e) => e.actor_id === C.id)?.details.byCreator])
  check('a dead old server is recorded as not told', true, log.filter((e) => e.action === 'email.proposed').some((e) => e.details.toldOldServer === false))
  check('no entry holds a password', false, [SAVED, SECRET, SECRET2, ANOTHER].some((s) => JSON.stringify(log).includes(s)))
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  if (trap) await trap.close()
  if (slow) await slow.close()
  await clearMailLimits(...users)
  if (saved) {
    await restoreEmail(saved)
    // Turning email off sets confirmation links to Off: that is put back too
    const [now] = await query(`select * from instance_settings where id = 1`)
    check('(the email settings are put back as they were, confirmation links included)', [true, true],
      ['email_verification' in saved, Object.keys(saved).every((k) => String(now[k]) === String(saved[k]))])
  }
  for (const u of users) {
    await query(`delete from two_factor where user_id = $1`, [u.id])
    await query(`update "user" set role = 'member', two_factor_enabled = false where id = $1`, [u.id])
    await deleteAccount(u)
  }
  if (roleId) await query(`delete from instance_roles where id = $1`, [roleId])
  redis.disconnect()
}
await finish()
