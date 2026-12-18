// 0.9.18, part six: reporting a person where no server is in question (a conversation's head, a friend's row) goes to
// the instance's Admins, with their profile as it was then: name, picture and About, kept when they change it (the
// picture a copy the report owns, served only to those handling it), and nothing from a conversation. Only someone
// linked to them may (a server or a conversation in common, friends, a friend request or a block either way); anyone
// else gets GET /api/users/:id's 404. One open report per person; each reporter keeps their own look at the profile and
// every note they added. A report about someone who handles the queue is hidden from them (the others are told), and
// shown to them without who reported it only when nobody else can handle it. Refusals, the rate limit, and the server
// queue's profile too.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { REPO, BASE, ORIGIN, PASSWORD, cookieOf, check, finish, http, query, signUp, signIn, deleteAccount, cleanupLeftovers, connect, emit, joinByInvite, setRank, sleep, envVar, seededRole } from './helpers.mjs'

const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const P = 'it-personrep'
const users = []
const sockets = []
const servers = []

const friendsRows = async (a, b) => query(`insert into friends (user_id, friend_id) values ($1, $2), ($2, $1) on conflict do nothing`, [a.id, b.id])
const unfriendRows = async (a, b) => query(`delete from friends where (user_id = $1 and friend_id = $2) or (user_id = $2 and friend_id = $1)`, [a.id, b.id])
const upload = async (u, file) => {
  const form = new FormData()
  form.append('file', new Blob([readFileSync(new URL(`./fixtures/${file}`, import.meta.url))]), file)
  const res = await fetch(BASE + '/api/users/me/avatar', { method: 'POST', headers: { Cookie: u.cookie, Origin: ORIGIN }, body: form })
  return (await res.json()).image
}
const fetchFile = async (cookie, url) => {
  const res = await fetch(BASE + url, { headers: { Origin: ORIGIN, ...(cookie && { Cookie: cookie }) } })
  return { status: res.status, type: res.headers.get('content-type'), bytes: Buffer.from(await res.arrayBuffer()) }
}

// With RATE_LIMITS=on (where the reports and block limits are tried), this suite's thirty-odd accounts pass the sign-in
// layer's limits for one address (signing up, in, deleting, a live connection's session): it forgets those between its
// batches, as clearResetLimits does for its own
const roomToSignUp = async () => {
  const redis = new Redis(envVar('REDIS_URL'))
  const keys = await redis.keys('limit:auth:*')
  if (keys.length) await redis.del(...keys)
  redis.disconnect()
}

await roomToSignUp()
await cleanupLeftovers(P)

try {
  await roomToSignUp()
  const A = await signUp(P, 'a', 'Ana Reporter'), B = await signUp(P, 'b', 'Bram Reported'), C = await signUp(P, 'c', 'Cleo Second')
  const D = await signUp(P, 'd', 'Dov Blocked'), Ad = await signUp(P, 'admin', 'Ada Admin'), Ad2 = await signUp(P, 'admin2', 'Abe Admin'), Z = await signUp(P, 'z', 'Zed Gone')
  users.push(A, B, C, D, Ad, Ad2, Z)
  for (const x of [Ad, Ad2]) { await setRank(x.id, 'admin'); x.cookie = (await signIn(x.email)).cookie }
  await http(B.cookie, 'POST', '/api/auth/update-user', { bio: 'Collects old saws.' })
  const firstPicture = await upload(B, 'clamp.png')
  const firstBytes = (await fetchFile(B.cookie, firstPicture)).bytes
  for (const [x, y] of [[A, B], [C, B], [C, D], [A, D], [Z, D], [A, Ad2]]) await friendsRows(x, y)
  const report = (who, body) => http(who.cookie, 'POST', '/api/reports', body)
  const rowsFor = async (userId) => query(`select id, scope, kind, server_id, snapshot from reports where target_user_id = $1 and status = 'open'`, [userId])
  const adminQueue = async (who = Ad) => (await http(who.cookie, 'GET', '/api/instance/reports')).json
  const seenBy = async (who, userId) => (await adminQueue(who)).reports.find((r) => r.target?.id === userId && r.kind === 'user')

  // ------------------------------------------------------------ the Admins' queue is told
  const adminSocket = await connect(Ad)
  sockets.push(adminSocket)
  const told = []
  adminSocket.on('reports:changed', (e) => told.push(e))
  await sleep(200)

  // ------------------------------------------------------------ reporting someone
  const first = await report(A, { userId: B.id, reason: 'harassment', details: 'Their name is a slur aimed at me.' })
  check('a person, with no server: to the instance’s Admins', [201, 'instance'], [first.status, first.json?.to])
  let rows = await rowsFor(B.id)
  check('one open report, instance-wide, about the person', [1, 'instance', 'user', null], [rows.length, rows[0]?.scope, rows[0]?.kind, rows[0]?.server_id])
  check('…carrying their profile as it was: name, picture (and the report’s copy of it), About, when, and nothing else',
    ['at', 'bio', 'image', 'name', 'picture', 'where'], Object.keys(rows[0]?.snapshot ?? {}).sort())
  check('…its words', ['Bram Reported', 'Collects old saws.', firstPicture], [rows[0]?.snapshot.name, rows[0]?.snapshot.bio, rows[0]?.snapshot.image])
  check('…the copy is the report’s own, under reports/<report>/', true, new RegExp(`^reports/${rows[0]?.id}/[a-f0-9]{32}\\.webp$`).test(rows[0]?.snapshot.picture ?? ''))
  await sleep(300)
  check('the Admins’ queues are told (no details)', true, told.some((e) => e.serverId === null))
  let seen = await seenBy(Ad, B.id)
  check('ReportView.profile: exactly name, image, bio, at', ['at', 'bio', 'image', 'name'], Object.keys(seen?.profile ?? {}).sort())
  const kept = seen?.profile?.image
  check('…its picture at the report’s own address, not the public /media one', true, new RegExp(`^/api/reports/${seen?.id}/picture/[a-f0-9]{32}\\.webp$`).test(kept ?? ''))
  check('…each reporter’s own look at it, and their notes with times', [true, ['Their name is a slur aimed at me.']], [!!seen?.reporters[0]?.profile, seen?.reporters[0]?.notes?.map((n) => n.text)])

  // ------------------------------------------------------------ the picture outlives the avatar
  const secondPicture = await upload(B, 'hills.png')
  check('they change their picture: the one they had is gone from /media', [true, 404], [secondPicture !== firstPicture, (await fetchFile(null, firstPicture)).status])
  let got = await fetchFile(Ad.cookie, kept)
  check('…the Admin still gets the picture as it was reported', [200, 'image/webp', true], [got.status, got.type, got.bytes.equals(firstBytes)])
  check('…not a member', 404, (await fetchFile(A.cookie, kept)).status)
  check('…not the person reported', 404, (await fetchFile(B.cookie, kept)).status)
  check('…not someone signed out', 401, (await fetchFile(null, kept)).status)
  check('…nor any name but the report’s files', 404, (await fetchFile(Ad.cookie, kept.replace(/[a-f0-9]{32}\.webp$/, 'f'.repeat(32) + '.webp'))).status)

  // ------------------------------------------------------------ one report; reporting again
  check('the same reporter again', 201, (await report(A, { userId: B.id, reason: 'spam', details: 'And now they spam my requests.' })).status)
  const reporters = async () => query(`select rr.reporter_id, rr.reason, rr.details, rr.notes, rr.updated_at, rr.profile from report_reporters rr join reports r on r.id = rr.report_id where r.target_user_id = $1 and r.status = 'open' order by rr.created_at`, [B.id])
  rows = await rowsFor(B.id)
  let mine = (await reporters())[0]
  check('…still one report, one reporter', [1, 1], [rows.length, (await reporters()).length])
  check('…their newer reason; the earlier note kept, the new one after it, each with its time', ['spam', ['Their name is a slur aimed at me.', 'And now they spam my requests.'], true],
    [mine?.reason, mine?.notes.map((n) => n.text), mine?.notes.every((n) => !!Date.parse(n.at))])
  check('…and when they last reported it', true, !!mine?.updated_at)
  check('…their look at the profile is as it is now (the new picture, a copy of its own)', [secondPicture, true], [mine?.profile?.image, !!mine?.profile?.picture && mine.profile.picture !== rows[0].snapshot.picture])
  await report(A, { userId: B.id, reason: 'harassment' })
  check('…without a note: the notes as they were', ['harassment', 2], [(await reporters())[0]?.reason, (await reporters())[0]?.notes.length])
  const about = (await http(A.cookie, 'GET', `/api/reports/about/${B.id}`)).json.report
  check('their own open report, for the dialog: reason and notes', ['harassment', 2], [about?.reason, about?.notes.length])
  check('…nothing for someone else’s', null, (await http(C.cookie, 'GET', `/api/reports/about/${B.id}`)).json.report)
  await report(A, { userId: B.id, reason: 'harassment', details: 'Only this one matters.', clearNotes: true })
  check('…taking back their earlier notes, then adding one', ['Only this one matters.'], (await reporters())[0]?.notes.map((n) => n.text))

  // ------------------------------------------------------------ a second reporter, after the profile changed
  await http(B.cookie, 'POST', '/api/auth/update-user', { name: 'Bram Innocent', bio: 'Nothing to see here.' })
  check('someone else reporting them joins the same report', [201, 1, 2], [(await report(C, { userId: B.id, reason: 'harassment' })).status, (await rowsFor(B.id)).length, (await reporters()).length])
  seen = await seenBy(Ad, B.id)
  const cleo = seen?.reporters.find((r) => r.id === C.id)
  // bit: instance HANDLE_REPORTS granted
  check('the Admins see it in Instance admin’s reports', [true, 'instance', 2], [!!seen, seen?.scope, seen?.reporters.length])
  check('…the profile as it was when first reported, not as it is now', ['Bram Reported', 'Collects old saws.'], [seen?.profile?.name, seen?.profile?.bio])
  check('…the second reporter’s own look: as it was when they reported it', ['Bram Innocent', 'Nothing to see here.', true], [cleo?.profile?.name, cleo?.profile?.bio, /^\/api\/reports\//.test(cleo?.profile?.image ?? '')])
  check('…and who they are now', 'Bram Innocent', seen?.target?.name)
  await http(B.cookie, 'DELETE', '/api/users/me/avatar')
  check('they take their picture off: both copies still served to the Admin', [200, 200], [(await fetchFile(Ad.cookie, seen.profile.image)).status, (await fetchFile(Ad.cookie, cleo.profile.image)).status])
  // bit: instance HANDLE_REPORTS refused
  check('members don’t see Instance admin’s reports', true, [403, 404].includes((await http(A.cookie, 'GET', '/api/instance/reports')).status))

  // ------------------------------------------------------------ a report from before 0.9.18 (no picture, no time)
  const [old] = await query(`insert into reports (scope, kind, reason, target_user_id, snapshot) values ('instance', 'user', 'spam', $1, $2) returning id`, [D.id, JSON.stringify({ name: 'Dov Blocked', bio: 'Old About.', where: 'Dov Blocked' })])
  await query(`insert into report_reporters (report_id, reporter_id, reason, details) values ($1, $2, 'spam', 'An old note.')`, [old.id, C.id])
  const oldView = (await adminQueue()).reports.find((r) => r.id === old.id)
  check('a report from before: its profile with no picture, at the report’s time; its one note', ['Dov Blocked', null, true, ['An old note.']],
    [oldView?.profile?.name, oldView?.profile?.image, !!Date.parse(oldView?.profile?.at), oldView?.reporters[0]?.notes?.map((n) => n.text)])
  await query(`delete from reports where id = $1`, [old.id])

  // ------------------------------------------------------------ a report about an Admin
  await upload(Ad2, 'clamp.png')
  check('an Admin can be reported', 201, (await report(A, { userId: Ad2.id, reason: 'harassment', details: 'Abe keeps threatening to ban me.' })).status)
  const aboutAbe = await seenBy(Ad, Ad2.id)
  check('…the other Admins see it, told it’s about an Admin who can’t see it', [true, true], [!!aboutAbe, aboutAbe?.aboutHandler])
  check('…the Admin reported doesn’t: not in their queue, not in its counts', [undefined, (await adminQueue()).open - 1], [await seenBy(Ad2, Ad2.id), (await adminQueue(Ad2)).open])
  check('…can’t close it', 404, (await http(Ad2.cookie, 'POST', `/api/reports/${aboutAbe.id}/resolve`, { outcome: 'dismissed' })).status)
  check('…nor fetch the picture it kept (the other Admins can)', [true, 404, 200], [!!aboutAbe.profile.image, (await fetchFile(Ad2.cookie, aboutAbe.profile.image)).status, (await fetchFile(Ad.cookie, aboutAbe.profile.image)).status])
  check('…the reporter isn’t told it reaches them (others handle reports)', false, (await http(A.cookie, 'GET', `/api/reports/where?userId=${Ad2.id}`)).json.reachesThem)
  // The audit log: closing it is recorded, and left out of the log the Admin reported reads
  check('another Admin closes it', 204, (await http(Ad.cookie, 'POST', `/api/reports/${aboutAbe.id}/resolve`, { outcome: 'dismissed' })).status)
  const resolvedAbout = async (who) => ((await http(who.cookie, 'GET', '/api/instance/audit?limit=100')).json.entries ?? []).filter((e) => e.action === 'report.resolve' && e.target?.id === Ad2.id).length
  check('…in the audit log for the other Admins, not for the one it was about', [1, 0], [await resolvedAbout(Ad), await resolvedAbout(Ad2)])

  // ------------------------------------------------------------ closed: the person reported learns nothing
  const noticeOf = async (u) => query(`select text from user_notices where user_id = $1`, [u.id])
  const before = [(await noticeOf(A)).length, (await noticeOf(C)).length]
  check('closing it', 204, (await http(Ad.cookie, 'POST', `/api/reports/${seen.id}/resolve`, { outcome: 'acted' })).status)
  check('…its reporters are told it was reviewed', [before[0] + 1, before[1] + 1], [(await noticeOf(A)).length, (await noticeOf(C)).length])
  check('…the person reported is told nothing, and nothing names who reported them', [0, false],
    [(await noticeOf(B)).length, (await noticeOf(B)).some((n) => /Ana|Cleo/.test(n.text))])

  // ------------------------------------------------------------ who may report: a link to them
  await roomToSignUp()
  const R = await signUp(P, 'r', 'Rhea Linked')
  const T = {}
  for (const k of ['server', 'conversation', 'friends', 'sent', 'received', 'blocked', 'blocker', 'none']) T[k] = await signUp(P, `t-${k}`, `Tess ${k}`)
  users.push(R, ...Object.values(T))
  const place = (await http(R.cookie, 'POST', '/api/servers', { name: 'Porch' })).json
  servers.push([R, place.server.id])
  await joinByInvite(R, place.server.id, T.server)
  await friendsRows(R, T.conversation)
  await http(R.cookie, 'POST', '/api/dms', { userId: T.conversation.id })
  await unfriendRows(R, T.conversation)
  await friendsRows(R, T.friends)
  await query(`insert into friend_requests (from_id, to_id) values ($1, $2), ($3, $1)`, [R.id, T.sent.id, T.received.id])
  await query(`insert into blocks (blocker_id, blocked_id) values ($1, $2), ($3, $1)`, [R.id, T.blocked.id, T.blocker.id])
  for (const k of ['server', 'conversation', 'friends', 'sent', 'received', 'blocked', 'blocker']) {
    check(`linked by ${k === 'sent' ? 'a request they were sent' : k === 'received' ? 'a request from them' : k === 'blocked' ? 'a block of yours (alone)' : k === 'blocker' ? 'a block of theirs (alone)' : k === 'server' ? 'a server in common' : k === 'conversation' ? 'a conversation (no longer friends)' : 'a friendship'}: may report`,
      201, (await report(R, { userId: T[k].id, reason: 'other' })).status)
  }
  const refused = await report(R, { userId: T.none.id, reason: 'other' })
  const usersRoute = await http(R.cookie, 'GET', `/api/users/${T.none.id}`)
  check('no link: refused with the same 404 as GET /api/users/:id', [404, 404, true], [refused.status, usersRoute.status, JSON.stringify(refused.json) === JSON.stringify(usersRoute.json)])
  check('…and the same for an account that doesn’t exist', [404, JSON.stringify(usersRoute.json)], [(await report(R, { userId: 'no-such-account-0000', reason: 'spam' })).status, JSON.stringify((await report(R, { userId: 'no-such-account-0000', reason: 'spam' })).json)])
  check('…nothing filed', 0, (await rowsFor(T.none.id)).length)

  // ------------------------------------------------------------ in a server: its moderators, and a profile there too
  await roomToSignUp()
  const Mo = await signUp(P, 'mod', 'Moss Moderator'), Mb = await signUp(P, 'member', 'Mira Member')
  users.push(Mo, Mb)
  const shop = (await http(R.cookie, 'POST', '/api/servers', { name: 'Shop' })).json
  const shopId = shop.server.id
  servers.push([R, shopId])
  await joinByInvite(R, shopId, Mo, Mb)
  const modRole = seededRole((await http(R.cookie, 'GET', `/api/servers/${shopId}/roles`)).json.roles, 'proctor')
  const serverQueue = async (who) => (await http(who.cookie, 'GET', `/api/servers/${shopId}/reports`)).json
  // The Master, reported in their own server with nobody else to handle it: shown to them, without who or what
  // The Master, the server's only moderator, reported in their own server: filed already passed up to the Admins
  check('the dialog is told beforehand: the Master is the only moderator, so it goes to the Admins', { to: 'instance', reachesThem: false },
    (await http(Mb.cookie, 'GET', `/api/reports/where?userId=${R.id}&serverId=${shopId}`)).json)
  const toMaster = await report(Mb, { userId: R.id, serverId: shopId, reason: 'harassment', details: 'Mira’s note about Rhea.' })
  check('a member reports the Master in their own server: told it went to the instance', [201, 'instance'], [toMaster.status, toMaster.json?.to])
  check('…filed already passed up to the instance’s Admins, by Slandr in the audit log', [1, true, 1], [(await rowsFor(R.id)).length, !!(await query(`select passed_up_at from reports where target_user_id = $1 and status = 'open'`, [R.id]))[0]?.passed_up_at,
    (await query(`select 1 from audit_log where action = 'report.pass-up' and target_user_id = $1 and actor_id is null`, [R.id])).length])
  check('…the Master doesn’t see it, nor count it on Home', [undefined, 0], [(await serverQueue(R)).reports.find((r) => r.target?.id === R.id), (await http(R.cookie, 'GET', '/api/users/me/held')).json.servers.find((s) => s.serverId === shopId)?.reports ?? 0])
  const upView = await seenBy(Ad, R.id)
  check('…the Admins do, in full: who reported it and what they said', [true, 'Mira Member', ['Mira’s note about Rhea.'], undefined],
    [!!upView, upView?.reporters[0]?.name, upView?.reporters[0]?.notes?.map((n) => n.text), upView?.aboutYou])
  check('…the Master can’t close it', 404, (await http(R.cookie, 'POST', `/api/reports/${upView.id}/resolve`, { outcome: 'dismissed' })).status)
  await http(R.cookie, 'PUT', `/api/servers/${shopId}/roles/${modRole.id}/members/${Mo.id}`)
  check('with a moderator, the dialog is told it stays in the server', { to: 'server', reachesThem: false }, (await http(Mb.cookie, 'GET', `/api/reports/where?userId=${R.id}&serverId=${shopId}`)).json)
  check('a moderator arrives: the Master still doesn’t see it', undefined, (await serverQueue(R)).reports.find((r) => r.target?.id === R.id))
  const modView = (await serverQueue(Mo)).reports.find((r) => r.target?.id === R.id)
  check('…the moderator does, in full, marked as with the Admins and about a moderator', [true, 'Mira Member', true, true], [!!modView, modView?.reporters[0]?.name, modView?.passedUp, modView?.aboutHandler])
  // A moderator reported in their own server
  check('a member reports a moderator', 201, (await report(Mb, { userId: Mo.id, serverId: shopId, reason: 'spam' })).status)
  check('…hidden from that moderator, in the queue and on Home', [undefined, 0],
    [(await serverQueue(Mo)).reports.find((r) => r.target?.id === Mo.id), ((await http(Mo.cookie, 'GET', '/api/users/me/held')).json.servers.find((s) => s.serverId === shopId)?.reports ?? 0) - (await serverQueue(Mo)).open])
  const onMaster = (await serverQueue(R)).reports.find((r) => r.target?.id === Mo.id)
  check('…the Master sees it, told it’s about a moderator, not passed up', [true, true, false], [!!onMaster, onMaster?.aboutHandler, onMaster?.passedUp])
  check('…the server queue carries the profile', ['at', 'bio', 'image', 'name'], Object.keys(onMaster?.profile ?? {}).sort())
  // ------------------------------------------------------------ the only moderator left: passed up later (0.9.18)
  const until = async (fn, want, ms = 5000) => { const end = Date.now() + ms; let got; do { got = await fn(); if (JSON.stringify(got) === JSON.stringify(want)) break; await sleep(100) } while (Date.now() < end); return got }
  const passedUp = async (userId) => !!(await query(`select passed_up_at from reports where target_user_id = $1 and status = 'open' and kind = 'user'`, [userId]))[0]?.passed_up_at
  const autoEntry = async (userId) => (await query(`select actor_id from audit_log where action = 'report.pass-up' and target_user_id = $1 and (details->>'auto')::boolean`, [userId])).length
  await roomToSignUp()
  const placeFor = async (tag) => {
    await roomToSignUp()
    const M0 = await signUp(P, `${tag}-master`, `Mae ${tag}`), Md = await signUp(P, `${tag}-mod`, `Mo ${tag}`), Mm = await signUp(P, `${tag}-member`, `Mel ${tag}`)
    users.push(M0, Md, Mm)
    const made = (await http(M0.cookie, 'POST', '/api/servers', { name: `Yard ${tag}` })).json
    servers.push([M0, made.server.id])
    await joinByInvite(M0, made.server.id, Md, Mm)
    const role = seededRole((await http(M0.cookie, 'GET', `/api/servers/${made.server.id}/roles`)).json.roles, 'proctor')
    await http(M0.cookie, 'PUT', `/api/servers/${made.server.id}/roles/${role.id}/members/${Md.id}`)
    return { M0, Md, Mm, id: made.server.id, role }
  }
  {
    const y = await placeFor('kick')
    await report(y.Mm, { userId: y.M0.id, serverId: y.id, reason: 'harassment' })
    check('a report about the Master while a moderator is there: stays in the server', false, await passedUp(y.M0.id))
    check('…the Master removes the moderator', 204, (await http(y.M0.cookie, 'DELETE', `/api/servers/${y.id}/members/${y.Md.id}`)).status)
    // The audit entry is written after the report is marked (lib/reports.ts, a second statement): waited for too
    check('…the report goes to the Admins, passed up by Slandr in the audit log', [true, 1], [await until(() => passedUp(y.M0.id), true), await until(() => autoEntry(y.M0.id), 1)])
    check('…with no actor', null, (await query(`select actor_id from audit_log where action = 'report.pass-up' and target_user_id = $1`, [y.M0.id]))[0]?.actor_id)
    check('…and the Admins see it', true, !!(await seenBy(Ad, y.M0.id)))
  }
  {
    const y = await placeFor('role')
    await report(y.Mm, { userId: y.M0.id, serverId: y.id, reason: 'harassment' })
    await http(y.M0.cookie, 'DELETE', `/api/servers/${y.id}/roles/${y.role.id}/members/${y.Md.id}`)
    check('the moderator’s role taken away: the report about the Master goes to the Admins', true, await until(() => passedUp(y.M0.id), true))
  }
  {
    const y = await placeFor('transfer')
    await report(y.Mm, { userId: y.Md.id, serverId: y.id, reason: 'spam' })
    const asked = await http(y.M0.cookie, 'POST', `/api/servers/${y.id}/transfer`, { toUserId: y.Md.id, phrase: `I relinquish the server unto ${y.Md.name}`, password: PASSWORD })
    const took = await http(y.Md.cookie, 'POST', `/api/servers/${y.id}/transfer/accept`)
    check('ownership goes to the moderator who was reported', [true, 200], [asked.status < 300, took.status])
    servers.push([y.Md, y.id])
    check('…the old Master (now a Ministrator) still handles reports: it stays in the server', false, await passedUp(y.Md.id))
    await http(y.M0.cookie, 'DELETE', `/api/servers/${y.id}/leave`)
    check('…the old Master leaves: the new Master is the only moderator, and it goes to the Admins', true, await until(() => passedUp(y.Md.id), true))
    // The new Master looking at their queue (nothing to see) or at Home doesn't bring it back
    check('…they don’t see it', undefined, (await http(y.Md.cookie, 'GET', `/api/servers/${y.id}/reports`)).json.reports.find((r) => r.target?.id === y.Md.id))
  }
  {
    // The other moderator deactivates their account: they keep their roles but can't act, so they don't count
    const y = await placeFor('deact')
    await report(y.Mm, { userId: y.M0.id, serverId: y.id, reason: 'harassment' })
    check('a report about the Master with a moderator there: stays in the server', false, await passedUp(y.M0.id))
    check('…the moderator deactivates their account', true, (await http(y.Md.cookie, 'POST', '/api/users/me/deactivate', { password: PASSWORD })).status < 300)
    check('…a deactivated moderator doesn’t count: it goes to the Admins', true, await until(() => passedUp(y.M0.id), true))
    await query(`update "user" set deactivated_at = null, deactivated_by = null where id = $1`, [y.Md.id])
    y.Md.cookie = (await signIn(y.Md.email)).cookie
  }
  {
    // A bot holding the Moderator role doesn't count either: filed with only a bot beside the Master, it goes up at once
    const y = await placeFor('bot')
    await http(y.M0.cookie, 'DELETE', `/api/servers/${y.id}/roles/${y.role.id}/members/${y.Md.id}`)
    const bot = (await http(y.M0.cookie, 'POST', '/api/bots', { name: `Sweeper ${T.none.id.slice(0, 4)}` })).json?.bot
    const added = bot && await http(y.M0.cookie, 'POST', `/api/servers/${y.id}/bots`, { botId: bot.id, roleIds: [y.role.id] })
    if (!bot || added.status !== 201) console.log(`  SKIP  a moderator bot (bots can't be made or added here: ${added?.status ?? 'no bot'})`)
    else {
      check('a bot holds the Moderator role', 1, (await query(`select 1 from member_roles where user_id = $1 and role_id = $2`, [bot.id, y.role.id])).length)
      const sent = await report(y.Mm, { userId: y.M0.id, serverId: y.id, reason: 'harassment' })
      check('…a report about the Master: a bot doesn’t count, so it goes to the Admins at once', [201, 'instance', true], [sent.status, sent.json?.to, await passedUp(y.M0.id)])
      await http(y.M0.cookie, 'DELETE', `/api/bots/${bot.id}`)
    }
  }
  // The dialog's question asks what POST asks
  check('where: someone outside the server, 404', 404, (await http(T.none.cookie, 'GET', `/api/reports/where?userId=${R.id}&serverId=${shopId}`)).status)
  check('where: someone with no link, 404', 404, (await http(T.none.cookie, 'GET', `/api/reports/where?userId=${Mb.id}`)).status)

  // A message report carries no profile
  await roomToSignUp()
  const sm = await connect(R)
  sockets.push(sm)
  await emit(sm, 'channel:join', { channelId: shop.defaultChannelId })
  const said = (await emit(sm, 'message:send', { channelId: shop.defaultChannelId, content: 'Sweep up before you go.', nonce: crypto.randomUUID() })).messageId
  await report(Mb, { messageId: said, reason: 'other' })
  const msgView = (await serverQueue(Mo)).reports.find((r) => r.kind === 'message')
  check('a message report: no profile in it', [true, false], [!!msgView, 'profile' in (msgView ?? {})])

  // ------------------------------------------------------------ the Creator, with nobody else to handle reports
  // Only where the suite's Admins are the only others (an isolated instance): they step down for it
  for (const x of [Ad, Ad2]) await setRank(x.id, 'user')
  const [creator] = await query(`select id, email from "user" where role = 'creator' and deactivated_at is null limit 1`)
  if (creator) await friendsRows(A, creator)
  const toCreator = creator && (await http(A.cookie, 'GET', `/api/reports/where?userId=${creator.id}`)).json
  if (!toCreator?.reachesThem) console.log('  SKIP  the Creator alone (other people handle reports on this instance)')
  else {
    check('reporting the Creator, the only one who handles reports: the dialog is told it reaches them', { to: 'instance', reachesThem: true }, toCreator)
    check('…it can still be filed', 201, (await report(A, { userId: creator.id, reason: 'other', details: 'Ana’s note about the Creator.' })).status)
    const signedIn = await http(null, 'POST', '/api/auth/sign-in/email', { email: creator.email, password: PASSWORD })
    if (signedIn.status !== 200) console.log('  SKIP  the Creator’s own view (their password isn’t the suites’)')
    else {
      const cookie = cookieOf(signedIn)
      const theirs = ((await http(cookie, 'GET', '/api/instance/reports')).json.reports ?? []).find((r) => r.target?.id === creator.id)
      check('…the Creator sees it as about them, without who reported it or what they said', [true, ['Someone'], [null], [undefined]],
        [theirs?.aboutYou, theirs?.reporters.map((r) => r.name), theirs?.reporters.map((r) => r.details), theirs?.reporters.map((r) => r.notes)])
      const closedAboutThem = async () => ((await http(cookie, 'GET', '/api/instance/audit?limit=100')).json.entries ?? []).filter((e) => e.action === 'report.resolve' && e.target?.id === creator.id).length
      const earlier = await closedAboutThem()
      check('…and may close it, which their own audit log shows', [204, earlier + 1], [(await http(cookie, 'POST', `/api/reports/${theirs.id}/resolve`, { outcome: 'dismissed' })).status, await closedAboutThem()])
    }
    await query(`delete from reports where target_user_id = $1`, [creator.id])
  }
  if (creator) await unfriendRows(A, creator)
  for (const x of [Ad, Ad2]) await setRank(x.id, 'admin')

  // ------------------------------------------------------------ blocking an id that's no one's
  // A block needs a link: without one, or for an id that's no one's, refused with GET /api/users/:id's 404
  const noOne = await http(R.cookie, 'PUT', `/api/friends/blocks/no-such-account-0000`), unlinked = await http(R.cookie, 'PUT', `/api/friends/blocks/${T.none.id}`)
  const usersSays = await http(R.cookie, 'GET', `/api/users/${T.none.id}`)
  check('blocking an id that’s no one’s, or someone with no link: the same 404 as GET /api/users/:id', [404, 404, true, true],
    [noOne.status, unlinked.status, JSON.stringify(noOne.json) === JSON.stringify(usersSays.json), JSON.stringify(unlinked.json) === JSON.stringify(usersSays.json)])
  check('…someone linked: blocked', 204, (await http(R.cookie, 'PUT', `/api/friends/blocks/${T.server.id}`)).status)
  check('…nothing written for either; a real block for someone linked', [0, 0, 1], [(await query(`select 1 from blocks where blocker_id = $1 and blocked_id = 'no-such-account-0000'`, [R.id])).length,
    (await query(`select 1 from blocks where blocker_id = $1 and blocked_id = $2`, [R.id, T.none.id])).length, (await query(`select 1 from blocks where blocker_id = $1 and blocked_id = $2`, [R.id, T.server.id])).length])
  const withNone = (await http(R.cookie, 'GET', `/api/friends/with/${T.none.id}`)).json
  check('…their state says not blocked, and they aren’t in the blocked list', [false, false],
    [!!withNone?.blocked, ((await http(R.cookie, 'GET', '/api/friends')).json.blocked ?? []).some((b) => b.id === T.none.id)])
  check('…unblocking a block you don’t have: 204, as for one you do', [204, 204, 204],
    [(await http(R.cookie, 'DELETE', `/api/friends/blocks/${T.none.id}`)).status, (await http(R.cookie, 'DELETE', `/api/friends/blocks/no-such-account-0000`)).status, (await http(R.cookie, 'DELETE', `/api/friends/blocks/${T.server.id}`)).status])
  const redisB = new Redis(envVar('REDIS_URL'))
  try {
    await redisB.set(`limit:block:${R.id}`, 30, 'EX', 600)
    const limitedBlock = await http(R.cookie, 'PUT', `/api/friends/blocks/${T.friends.id}`)
    if (limitedBlock.status === 204) console.log('(rate limits are off on this server: the block limit’s check is skipped)')
    else check('past the blocking limit (30 in ten minutes)', 429, limitedBlock.status)
  } finally {
    await redisB.del(`limit:block:${R.id}`)
    redisB.disconnect()
  }

  // ------------------------------------------------------------ blocked, refused
  await http(C.cookie, 'PUT', `/api/friends/blocks/${D.id}`)
  check('someone you blocked can still be reported', 201, (await report(C, { userId: D.id, reason: 'harassment', details: 'Before I blocked them.' })).status)
  check('not yourself', 400, (await report(A, { userId: A.id, reason: 'spam' })).status)
  check('a reason from the list', 400, (await report(A, { userId: D.id, reason: 'annoying' })).status)
  check('a note of 500 characters at most', 400, (await report(A, { userId: D.id, reason: 'other', details: 'x'.repeat(501) })).status)
  check('a person or a message, not both', 400, (await report(A, { userId: D.id, messageId: '00000000-0000-0000-0000-000000000000', reason: 'other' })).status)
  check('signed out', 401, (await http(null, 'POST', '/api/reports', { userId: D.id, reason: 'spam' })).status)
  await query(`update "user" set deactivated_at = now() where id = $1`, [Z.id])
  const gone = (await signIn(Z.email)).cookie
  check('a deactivated account reports nobody', 403, (await http(gone, 'POST', '/api/reports', { userId: D.id, reason: 'spam' })).status)
  await query(`update "user" set deactivated_at = null where id = $1`, [Z.id])

  // ------------------------------------------------------------ the rate limit (only where RATE_LIMITS is on)
  const redis = new Redis(envVar('REDIS_URL'))
  try {
    await redis.set(`limit:report:${A.id}`, 20, 'EX', 3600)
    const limited = await report(A, { userId: D.id, reason: 'spam' })
    if (limited.status === 201) console.log('(rate limits are off on this server: the limit’s check is skipped)')
    else check('past the reports limit (20 an hour)', 429, limited.status)
  } finally {
    await redis.del(`limit:report:${A.id}`)
    redis.disconnect()
  }
} catch (err) {
  console.error(err)
  check('the suite ran to the end', true, false)
} finally {
  for (const s of sockets) s.disconnect()
  for (const [owner, id] of servers) await http(owner.cookie, 'DELETE', `/api/servers/${id}`)
  for (const u of users) if (u.id) await query(`delete from reports where target_user_id = $1`, [u.id])
  await roomToSignUp()
  for (const u of users) await deleteAccount(u)
  await finish()
}
