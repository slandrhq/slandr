// Forgot password (1.4). Without email: a request goes to the Admins, who
// hand over a one-time link; the reply never says whether the account
// exists, and the Creator can't be reset this way. With email: the link
// arrives by email. Either way the link works once, and a reset signs out
// everywhere. Runs against Mailpit and puts the email settings back after.
import { spawnSync } from 'node:child_process'
import {
  check, finish, http, signUp, signIn, deleteAccount, cleanupLeftovers, query, connect, sleep, T, REPO, PASSWORD,
  takeOverEmail, restoreEmail, waitForMail, inbox, clearResetLimits, setRank, emailOn, notConfirmed, ORIGIN, checkAnswer } from './helpers.mjs'

const P = 'it-reset'
await cleanupLeftovers(P)
await clearResetLimits()

const NEW_PASSWORD = 'a-brand-new-password'
const tokenOf = (url) => new URL(url).searchParams.get('token')
const openRequests = (userId) => query(`select id, status, handled_by_id from password_reset_requests where user_id = $1 order by created_at`, [userId])

let saved, socket
const users = []
try {
  saved = await takeOverEmail()
  await query(`update instance_settings set email_enabled = false where id = 1`)
  const admin = await signUp(P, 'admin', 'Reset Admin'), plain = await signUp(P, 'user', 'Reset User'), other = await signUp(P, 'other', 'Reset Other')
  users.push(admin, plain, other)
  await setRank(admin.id, 'admin')
  const adminAgain = await signIn(admin.email) // the role is read at sign-in
  admin.cookie = adminAgain.cookie
  const [creator] = await query(`select id, email from "user" where role = 'creator' limit 1`)

  socket = await connect(admin)
  const counts = []
  socket.on('resetRequests:changed', ({ open }) => counts.push(open))
  await sleep(300)

  // ------------------------------------------------------------ asking, without email
  const ask = async (email) => http(null, 'POST', '/api/password-resets/request', { email }, await checkAnswer('reset'))
  const real = await ask(plain.email), missing = await ask(`nobody-${T}@test.local`), boss = await ask(creator.email)
  check('same reply for an account, no account and the Creator', [200, 200, 200, true, true],
    [real.status, missing.status, boss.status, JSON.stringify(real.json) === JSON.stringify(missing.json), JSON.stringify(real.json) === JSON.stringify(boss.json)])
  check('a request was made for the account', ['open'], (await openRequests(plain.id)).map((r) => r.status))
  check('none for the Creator', 0, (await query(`select 1 from password_reset_requests where user_id = $1 and status = 'open' and created_at > now() - interval '1 minute'`, [creator.id])).length)
  await ask(plain.email.toUpperCase())
  check('asking again adds nothing while one is open', 1, (await openRequests(plain.id)).length)
  check('a bad address is refused', 400, (await ask('not an address')).status)
  await sleep(300)
  check('Admins are told live', true, counts.length >= 1 && counts.at(-1) >= 1)

  // ------------------------------------------------------------ the Admins' list
  check('non-admins cannot see requests', 403, (await http(plain.cookie, 'GET', '/api/instance/reset-requests')).status)
  const list = await http(admin.cookie, 'GET', '/api/instance/reset-requests')
  const mine = list.json?.requests?.find((r) => r.user.id === plain.id)
  check('Admins see who asked', [200, plain.email, plain.name], [list.status, mine?.user.email, mine?.user.name])
  // bit: instance RESET_PASSWORDS refused
  check('non-admins cannot answer', 403, (await http(plain.cookie, 'POST', `/api/instance/reset-requests/${mine.id}/link`)).status)

  // Not for yourself: an Admin's own request is refused.
  await ask(admin.email)
  const own = (await openRequests(admin.id))[0]
  check('no link for your own request', 403, (await http(admin.cookie, 'POST', `/api/instance/reset-requests/${own.id}/link`)).status)
  check('dismiss a request', 204, (await http(admin.cookie, 'DELETE', `/api/instance/reset-requests/${own.id}`)).status)
  check('dismissed, by whom', ['dismissed', admin.id], [(await openRequests(admin.id))[0].status, (await openRequests(admin.id))[0].handled_by_id])
  check('dismissing twice is a 404', 404, (await http(admin.cookie, 'DELETE', `/api/instance/reset-requests/${own.id}`)).status)

  // Another Admin of the same rank can't be reset unasked from the Users page, nor through their request (0.9.13: a reset
  // link reaches only those ranked below, as the warning before giving a role says; the Creator answers them).
  const peer = await signUp(P, 'peer', 'Peer Admin')
  users.push(peer)
  await setRank(peer.id, 'admin')
  check('no unasked reset of another Admin', 403, (await http(admin.cookie, 'POST', `/api/instance/users/${peer.id}/reset-password`, { method: 'link' })).status)
  await ask(peer.email)
  const peerRequest = (await openRequests(peer.id))[0]
  const peerLink = await http(admin.cookie, 'POST', `/api/instance/reset-requests/${peerRequest.id}/link`)
  check("an Admin doesn't answer another Admin's request: only someone ranked above them does, and it says so", [403, false, 'Only someone ranked above them can answer their request.'],
    [peerLink.status, /\/reset-password\?token=/.test(peerLink.json?.url ?? ''), peerLink.json?.message])
  // Someone ranked above can't be answered: a role above Admin, held by the peer.
  const [topRole] = await query(`insert into instance_roles (name, permissions, position) values ('Test Boss ' || $1, 0, 1000) returning id`, [String(Date.now())])
  await query(`update "user" set instance_role_id = $2 where id = $1`, [peer.id, topRole.id])
  await ask(peer.email)
  const above = (await openRequests(peer.id)).find((r) => r.status === 'open')
  check('not someone ranked above you', 403, (await http(admin.cookie, 'POST', `/api/instance/reset-requests/${above.id}/link`)).status)
  await setRank(peer.id, 'admin')
  await query(`delete from instance_roles where id = $1`, [topRole.id])

  // A Creator request can't exist through the API; one made by hand still can't be answered.
  const [fake] = await query(`insert into password_reset_requests (id, user_id) values (gen_random_uuid()::text, $1) returning id`, [creator.id])
  check('no link for the Creator', 403, (await http(admin.cookie, 'POST', `/api/instance/reset-requests/${fake.id}/link`)).status)
  await query(`delete from password_reset_requests where id = $1`, [fake.id])

  // ------------------------------------------------------------ the link
  const second = await signIn(plain.email) // a second device, to be signed out
  // A link is a way into the account (0.9.18): Confirm it's you first, and the request stays open meanwhile
  await notConfirmed(admin)
  const lateLink = await http(admin.cookie, 'POST', `/api/instance/reset-requests/${mine.id}/link`)
  check('answering with a link asks Confirm it’s you first, and the request stays open', [403, 'CONFIRM_FIRST', 'open'], [lateLink.status, lateLink.json?.code, (await openRequests(plain.id))[0].status])
  const lateUnasked = await http(admin.cookie, 'POST', `/api/instance/users/${plain.id}/reset-password`, { method: 'link' })
  check('…as does a link made from the Users page', [403, 'CONFIRM_FIRST'], [lateUnasked.status, lateUnasked.json?.code])
  check('(confirmed)', 204, (await http(admin.cookie, 'POST', '/api/users/me/reauth', { password: PASSWORD })).status)
  const link = await http(admin.cookie, 'POST', `/api/instance/reset-requests/${mine.id}/link`)
  // bit: instance RESET_PASSWORDS granted
  check('Admin gets a one-time link', [200, true], [link.status, /\/reset-password\?token=/.test(link.json?.url ?? '')])
  check('request marked handled', ['handled', admin.id], [(await openRequests(plain.id))[0].status, (await openRequests(plain.id))[0].handled_by_id])
  check('answering twice is a 404', 404, (await http(admin.cookie, 'POST', `/api/instance/reset-requests/${mine.id}/link`)).status)
  const token = tokenOf(link.json.url)
  const info = await http(null, 'GET', `/api/password-resets/token?token=${encodeURIComponent(token)}`)
  check('the link knows whose it is', [200, plain.email], [info.status, info.json?.email])
  check('a made-up link does not', 404, (await http(null, 'GET', '/api/password-resets/token?token=nope')).status)
  check('too short a password refused', 400, (await http(null, 'POST', '/api/auth/reset-password', { token, newPassword: 'short' })).status)
  const reset = await http(null, 'POST', '/api/auth/reset-password', { token, newPassword: NEW_PASSWORD })
  check('password reset with the link', 200, reset.status)
  check('signed out everywhere', [401, 401], [(await http(plain.cookie, 'GET', '/api/auth/me')).status, (await http(second.cookie, 'GET', '/api/auth/me')).status])
  check('old password no longer works', 401, (await signIn(plain.email)).status)
  const fresh = await http(null, 'POST', '/api/auth/sign-in/email', { email: plain.email, password: NEW_PASSWORD })
  check('new password works', 200, fresh.status)
  check('the link is used up', [404, 400], [
    (await http(null, 'GET', `/api/password-resets/token?token=${encodeURIComponent(token)}`)).status,
    (await http(null, 'POST', '/api/auth/reset-password', { token, newPassword: 'another-password' })).status,
  ])
  const [acct] = await query(`select updated_at from account where user_id = $1 and provider_id = 'credential'`, [plain.id])
  check('counts as the last password change', true, Date.now() - new Date(acct.updated_at).getTime() < 30_000)

  // An expired link is refused.
  await ask(other.email)
  const late = await http(admin.cookie, 'POST', `/api/instance/reset-requests/${(await openRequests(other.id))[0].id}/link`)
  const lateToken = tokenOf(late.json.url)
  await query(`update verification set expires_at = now() - interval '1 minute' where identifier = $1`, [`reset-password:${lateToken}`])
  check('an expired link is refused', [404, 400], [
    (await http(null, 'GET', `/api/password-resets/token?token=${encodeURIComponent(lateToken)}`)).status,
    (await http(null, 'POST', '/api/auth/reset-password', { token: lateToken, newPassword: NEW_PASSWORD })).status,
  ])

  // ------------------------------------------------------------ the server command
  // RESET_LINK_CMD runs it elsewhere, such as inside the server container (CI).
  const [bin, ...args] = (process.env.RESET_LINK_CMD ?? 'pnpm --silent --filter @slandr/server reset-link').split(' ')
  const resetLink = (address) => spawnSync(bin, [...args, address], { cwd: REPO, encoding: 'utf8' })
  const cmd = resetLink(other.email)
  const printed = cmd.stdout.match(/https?:\/\/\S+reset-password\?token=\S+/)?.[0]
  check('the server command prints a working link', [0, true], [cmd.status, !!printed])
  check('for that account', other.email, (await http(null, 'GET', `/api/password-resets/token?token=${encodeURIComponent(tokenOf(printed))}`)).json?.email)
  // A name with line breaks, terminal codes and a direction override in it (1.0.1) prints as plain escaped text
  const oddName = 'Ann\r\n\nReset link for Creator:\n  https://evil.example/\u001b]8;;https://evil.example\u0007\u001b[31m\u202egnp'
  const [{ name: realName }] = await query(`select name from "user" where email = $1`, [other.email])
  await query(`update "user" set name = $2 where email = $1`, [other.email, oddName])
  const odd = resetLink(other.email)
  await query(`update "user" set name = $2 where email = $1`, [other.email, realName])
  // eslint-disable-next-line no-control-regex
  const raw = odd.stdout.replace(/\n/g, '').match(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g)
  check('a name with line breaks and terminal codes prints as plain escaped text: one line for the name, one link, no code', [0, null, 2, true, true],
    [odd.status, raw, odd.stdout.split('\n').filter((l) => l.trim()).length, odd.stdout.startsWith('Reset link for Ann\\u000d\\u000a\\u000aReset link for Creator:\\u000a  https://evil.example/\\u001b]8;;'), /^ {2}https?:\/\/\S+reset-password\?token=\S+$/m.test(odd.stdout)])
  const nobody = resetLink(`nobody-${T}@test.local`)
  check('and says so when there is no account', [true, true], [nobody.status !== 0, /No account uses/.test(nobody.stderr + nobody.stdout)])

  // ------------------------------------------------------------ with email
  const from = `Slandr Test <no-reply-${T}@test.local>`
  // Email on through Mailpit, written to the settings (the Email page's own checks are email.test.mjs and mail-path.test.mjs).
  await emailOn(from)
  check('email on', true, (await http(null, 'GET', '/api/instance')).json.instance.emailEnabled)
  check('Admin requests are for instances without email', 409, (await ask(plain.email)).status)
  const byMail = await http(null, 'POST', '/api/auth/request-password-reset', { email: plain.email, redirectTo: `${ORIGIN}/reset-password` }, await checkAnswer('reset'))
  const noMail = await http(null, 'POST', '/api/auth/request-password-reset', { email: `nobody-${T}@test.local`, redirectTo: `${ORIGIN}/reset-password` }, await checkAnswer('reset'))
  check('same reply with or without an account', [200, true], [byMail.status, JSON.stringify(byMail.json) === JSON.stringify(noMail.json)])
  const mail = await waitForMail(plain.email)
  check('the reset email arrives', [1, true], [mail.length, /Reset your password/.test(mail[0]?.subject ?? '')])
  const mailed = mail[0]?.text.match(/https?:\/\/\S+reset-password\?token=\S+/)?.[0]
  check('with a link to the reset page', true, !!mailed && mailed.startsWith(`${ORIGIN}/reset-password?token=`))
  check('the emailed link works', 200, (await http(null, 'POST', '/api/auth/reset-password', { token: tokenOf(mailed), newPassword: PASSWORD })).status)
  check('signed in with it', 200, (await signIn(plain.email)).status)
  plain.cookie = (await signIn(plain.email)).cookie

  // Rate limit: three an hour per address (asking the Admins counts too),
  // then the same reply and no email.
  await clearResetLimits()
  const before = (await inbox(plain.email)).length
  for (let i = 0; i < 3; i++) await http(null, 'POST', '/api/auth/request-password-reset', { email: plain.email, redirectTo: `${ORIGIN}/reset-password` }, await checkAnswer('reset'))
  await sleep(1500)
  const after = (await inbox(plain.email)).length
  const limited = await http(null, 'POST', '/api/auth/request-password-reset', { email: plain.email, redirectTo: `${ORIGIN}/reset-password` }, await checkAnswer('reset'))
  await sleep(1500)
  check('past the limit: same reply, no email', [200, JSON.stringify(byMail.json), after], [limited.status, JSON.stringify(limited.json), (await inbox(plain.email)).length])
  check('three sent in the hour', 3, after - before)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  socket?.disconnect()
  if (saved) await restoreEmail(saved)
  await clearResetLimits()
  for (const u of users) await deleteAccount(u)
}
await finish()
