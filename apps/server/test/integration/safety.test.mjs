// Keeping servers safe (0.6.0): timeouts (3.49), slow mode (4.9), the
// new-member wait, lockdown, word filters and spam limits (4.8), reports
// and hearing back (3.47, 3.50, 4.7, 6.12), Confirm it's you before adding
// a passkey (5.16), and Download your data (5.17).
import { createRequire } from 'node:module'
import {
  check, finish, http, signUp, signIn, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep, setRank,
  fixtureInvite, deleteInvite, envVar, REPO, PASSWORD, T, BASE, seededRole, notConfirmed, checkAnswer } from './helpers.mjs'

const P = 'it-safe'
await cleanupLeftovers(P)
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const { unzipSync, strFromU8 } = createRequire(`${REPO}/apps/server/package.json`)('fflate')
const redis = new Redis(envVar('REDIS_URL'))

const O = await signUp(P, 'owner', 'Safe Owner'), Mo = await signUp(P, 'mod', 'Safe Mod'), A = await signUp(P, 'a', 'Alex Safe'),
  B = await signUp(P, 'b', 'Bea Safe'), C = await signUp(P, 'c', 'Cy Safe'), X = await signUp(P, 'x', 'Xan Outside'), Ad = await signUp(P, 'admin', 'Safe Admin')
const users = [O, Mo, A, B, C, X, Ad]
const sockets = []
const extraServers = []
let serverId
try {
  await setRank(Ad.id, 'admin')
  Ad.cookie = (await signIn(Ad.email)).cookie
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: `Safe ${T}` })).json
  serverId = created.server.id
  const general = created.defaultChannelId
  await joinByInvite(O, serverId, Mo, A, B, C)
  const roles = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${seededRole(roles, 'proctor').id}/members/${Mo.id}`)
  // Everyone here joined a while ago, so the new-member wait doesn't catch them.
  await query(`update server_members set joined_at = now() - interval '2 hours' where server_id = $1`, [serverId])

  const s = {}
  for (const u of [O, Mo, A, B, C]) { s[u.id] = await connect(u); sockets.push(s[u.id]); await emit(s[u.id], 'channel:join', { channelId: general }) }
  const post = (u, content, channelId = general) => emit(s[u.id], 'message:send', { channelId, content, nonce: crypto.randomUUID() })
  const safetyEvents = []
  s[A.id].on('server:safety', (e) => safetyEvents.push(e))

  // ------------------------------------------------------------ timeouts (3.49)
  const timeout = (who, target, minutes, reason) => http(who.cookie, 'POST', `/api/servers/${serverId}/members/${target.id}/timeout`, { minutes, reason })
  check('a member can’t time anyone out', 403, (await timeout(A, B, 10)).status)
  check('nobody times out the Master', 403, (await timeout(Mo, O, 10)).status)
  const t1 = await timeout(Mo, A, 10, 'Cooling off')
  check('a moderator times someone out', [200, true], [t1.status, !!t1.json.timedOutUntil])
  await sleep(200)
  check('their tabs are told', true, safetyEvents.some((e) => e.serverId === serverId && e.timedOutUntil))
  const aMsg = await post(B, 'hello from Bea')
  const blocked = await post(A, 'can I talk?')
  check('timed out: no posting', [false, 'TIMED_OUT'], [blocked.success, blocked.code])
  check('…no reacting', [403, 'TIMED_OUT'], [(await http(A.cookie, 'PUT', `/api/messages/${aMsg.messageId}/reactions/${encodeURIComponent('👍')}`)).status, (await http(A.cookie, 'PUT', `/api/messages/${aMsg.messageId}/reactions/${encodeURIComponent('👍')}`)).json?.code])
  check('…but reading works', 200, (await http(A.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).status)
  check('the composer can ask why', true, !!(await http(A.cookie, 'GET', `/api/servers/${serverId}/me/limits`)).json.timedOutUntil)
  check('lifting it early', 204, (await http(Mo.cookie, 'DELETE', `/api/servers/${serverId}/members/${A.id}/timeout`)).status)
  check('then they post again', true, (await post(A, 'back again')).success)
  check('in the audit log', 2, (await query(`select 1 from audit_log where server_id = $1 and action in ('member.timeout', 'member.timeout-lifted')`, [serverId])).length)
  // Moderators are held to a timeout like anyone: until 0.9.8 they posted and joined calls through one.
  check('the Master times a moderator out', 200, (await timeout(O, Mo, 10)).status)
  const modBlocked = await post(Mo, 'still here?')
  check('a timed-out moderator can’t post', [false, 'TIMED_OUT'], [modBlocked.success, modBlocked.code])
  check('…and their own standing shows it', true, !!(await http(Mo.cookie, 'GET', `/api/servers/${serverId}/me/limits`)).json.timedOutUntil)
  const voiceOn = (await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled
  const lounge = (await http(O.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'lounge', type: 'voice' })).json.channel
  const joinCall = (u) => http(u.cookie, 'POST', `/api/servers/${serverId}/channels/${lounge.id}/voice`)
  if (voiceOn) check('…nor join a call', [403, 'timed-out'], await joinCall(Mo).then((r) => [r.status, r.json.reason]))
  else console.log('SKIP  a timed-out moderator joining a call (voice is off)')
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/members/${Mo.id}/timeout`)
  check('lifted: they post again', true, (await post(Mo, 'back as well')).success)
  if (voiceOn) check('…and join calls', 200, (await joinCall(Mo)).status)
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/channels/${lounge.id}`)

  // ------------------------------------------------------------ slow mode (4.9)
  check('slow mode is a channel setting', 200, (await http(O.cookie, 'PATCH', `/api/servers/${serverId}/channels/${general}`, { slowModeSeconds: 30 })).status)
  check('only the choices offered', 400, (await http(O.cookie, 'PATCH', `/api/servers/${serverId}/channels/${general}`, { slowModeSeconds: 7 })).status)
  check('a first message goes', true, (await post(A, 'slow one')).success)
  const slow = await post(A, 'slow two')
  check('a second waits', [false, 'SLOW_MODE', true], [slow.success, slow.code, slow.limit?.seconds > 20 && slow.limit?.seconds <= 30])
  const modSlow = [await post(Mo, 'mod one'), await post(Mo, 'mod two')]
  check('moderators are slowed too', [true, false, 'SLOW_MODE'], [modSlow[0].success, modSlow[1].success, modSlow[1].code])
  const ownerSlow = [await post(O, 'owner one'), await post(O, 'owner two')]
  check('…and so is the Master', [true, false, 'SLOW_MODE'], [ownerSlow[0].success, ownerSlow[1].success, ownerSlow[1].code])
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/channels/${general}`, { slowModeSeconds: 0 })
  await redis.del(...(await redis.keys(`slow:${general}:*`)).concat('none'))

  // ------------------------------------------------------------ the new-member wait (4.8)
  check('only Manage server changes the wait', 403, (await http(Mo.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { newMemberWaitMinutes: 10 })).status)
  const wait = await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { newMemberWaitMinutes: 10 })
  check('the Master sets 10 minutes', [200, 10], [wait.status, wait.json.newMemberWaitMinutes])
  await joinByInvite(O, serverId, X)
  s[X.id] = await connect(X); sockets.push(s[X.id]); await emit(s[X.id], 'channel:join', { channelId: general })
  const newbie = await post(X, 'hi all')
  check('someone who just joined reads first', [false, 'NEW_MEMBER'], [newbie.success, newbie.code])
  check('…and the composer knows till when', true, !!(await http(X.cookie, 'GET', `/api/servers/${serverId}/me/limits`)).json.newMemberUntil)
  const modRoleId = seededRole(roles, 'proctor').id
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${modRoleId}/members/${X.id}`)
  const newMod = await post(X, 'hello as a moderator')
  check('a moderator who just joined waits too, and is shown it', [false, 'NEW_MEMBER', true], [newMod.success, newMod.code, !!(await http(X.cookie, 'GET', `/api/servers/${serverId}/me/limits`)).json.newMemberUntil])
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/roles/${modRoleId}/members/${X.id}`)
  check('people who joined earlier post as ever', true, (await post(B, 'still here')).success)
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { newMemberWaitMinutes: 0 })
  check('wait off: they post', true, (await post(X, 'hi all')).success)

  // ------------------------------------------------------------ lockdown (4.10)
  const lock = await http(Mo.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { lockdown: true })
  check('a moderator locks the server down', [200, true, 'Safe Mod'], [lock.status, !!lock.json.lockedDownAt, lock.json.lockedDownBy])
  const inv = (await http(O.cookie, 'POST', `/api/servers/${serverId}/invites`, {})).json.invite.code
  check('invites say so', true, (await http(null, 'GET', `/api/invites/${inv}`)).json.lockedDown)
  const late = await signUp(P, 'late', 'Late Joiner')
  users.push(late)
  const refused = await http(late.cookie, 'POST', `/api/invites/${inv}/accept`)
  check('nobody new joins', 423, refused.status)
  const fixture = await fixtureInvite({ serverId })
  const signup = await http(null, 'POST', '/api/auth/sign-up/email', { email: `${P}-signup-${T}@test.local`, password: PASSWORD, name: 'Blocked Signup', inviteCode: fixture.code }, await checkAnswer('sign-up'))
  await deleteInvite(fixture.id)
  check('not even by signing up with its invite', true, signup.status >= 400)
  await http(Mo.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { lockdown: false })
  check('lifted: they join', 200, (await http(late.cookie, 'POST', `/api/invites/${inv}/accept`)).status)

  // ------------------------------------------------------------ word filters (4.8; filters with an answer each since 0.9.12, see keeping-safe.test.mjs)
  // A filter as 0.6.0's word filters were: whole words, refused, and reported.
  const addFilter = (who, word, report) => http(who.cookie, 'POST', `/api/servers/${serverId}/filters`, { name: 'Word filters', words: [word], loose: false, report })
  check('only Manage server adds filters', 403, (await addFilter(Mo, 'scam*', true)).status)
  check('a * only at the end of a word', 400, (await addFilter(O, 'sc*am', false)).status)
  const f = await addFilter(O, 'scam*', true)
  check('a filter', 201, f.status)
  const caught = await post(A, 'what a total SCAMMER')
  check('a matching message isn’t posted', [false, 'WORD_FILTER'], [caught.success, caught.code])
  check('…and the sender is told why', true, /doesn’t allow/.test(caught.error))
  check('other words are fine', true, (await post(A, 'escapade')).success)
  const modCaught = await post(Mo, 'report scams to us')
  check('moderators are filtered too', [false, 'WORD_FILTER'], [modCaught.success, modCaught.code])
  const ownerCaught = await post(O, 'beware of scams')
  check('…and so is the Master', [false, 'WORD_FILTER'], [ownerCaught.success, ownerCaught.code])
  const mine = await post(A, 'an honest message')
  const edit = await http(A.cookie, 'PATCH', `/api/servers/${serverId}/channels/${general}/messages/${mine.messageId}`, { content: 'an honest scam' })
  check('editing into a filtered word is refused too', [403, 'WORD_FILTER'], [edit.status, edit.json?.code])
  check('it reported what it caught: three messages (a moderator’s and the Master’s too) and the edit', 4, (await query(`select 1 from reports where server_id = $1 and kind = 'filter'`, [serverId])).length)
  check('removing a filter', 204, (await http(O.cookie, 'DELETE', `/api/servers/${serverId}/filters/${f.json.filter.id}`)).status)

  // ------------------------------------------------------------ spam limits (4.8)
  const burst = []
  for (let i = 0; i < 8; i++) burst.push(await post(C, `burst ${i}`))
  const tripped = burst.find((r) => !r.success)
  check('a burst of messages trips the spam limit', 'SPAM_LIMIT', tripped?.code)
  check('…a 10-minute timeout', true, (await query(`select timed_out_until > now() + interval '9 minutes' as t from server_members where server_id = $1 and user_id = $2`, [serverId, C.id]))[0].t)
  check('…and a report', 1, (await query(`select 1 from reports where server_id = $1 and kind = 'spam' and target_user_id = $2`, [serverId, C.id])).length)
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/members/${C.id}/timeout`)
  await redis.del(...(await redis.keys(`spam:*:${serverId}:*`)).concat('none'))
  const modBurst = []
  for (let i = 0; i < 8; i++) modBurst.push(await post(Mo, `mod burst ${i}`))
  check('a moderator’s burst trips it too: a timeout and a report', ['SPAM_LIMIT', true, 1], [modBurst.find((r) => !r.success)?.code,
    (await query(`select timed_out_until > now() as t from server_members where server_id = $1 and user_id = $2`, [serverId, Mo.id]))[0].t,
    (await query(`select 1 from reports where server_id = $1 and kind = 'spam' and target_user_id = $2`, [serverId, Mo.id])).length])
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/members/${Mo.id}/timeout`)
  await redis.del(...(await redis.keys(`spam:*:${serverId}:*`)).concat('none'))
  const ownerBurst = []
  for (let i = 0; i < 8; i++) ownerBurst.push(await post(O, `owner burst ${i}`))
  check('the Master’s doesn’t, the one limit that passes them by: nobody acts on the Master, and that timeout would', [true, null], [ownerBurst.every((r) => r.success),
    (await query(`select timed_out_until as t from server_members where server_id = $1 and user_id = $2`, [serverId, O.id]))[0].t])
  // A timeout from before someone became the Master (a transfer) can't be lifted by anyone, so it doesn't hold them.
  await query(`update server_members set timed_out_until = now() + interval '1 hour' where server_id = $1 and user_id = $2`, [serverId, O.id])
  check('a timeout left on the Master doesn’t hold them, or show', [true, null], [(await post(O, 'still the Master')).success, (await http(O.cookie, 'GET', `/api/servers/${serverId}/me/limits`)).json.timedOutUntil])
  await query(`update server_members set timed_out_until = null where server_id = $1 and user_id = $2`, [serverId, O.id])
  await redis.del(...(await redis.keys(`spam:*:${serverId}:*`)).concat('none'))
  const repeats = []
  for (let i = 0; i < 4; i++) repeats.push(await post(B, 'buy my stuff'))
  check('the same message a 4th time trips it', [true, true, true, 'SPAM_LIMIT'], [...repeats.slice(0, 3).map((r) => r.success), repeats[3].code])
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/members/${B.id}/timeout`)
  await redis.del(...(await redis.keys(`spam:*:${serverId}:*`)).concat('none'))
  const many = await post(A, [O, Mo, B, C, X].map((u) => `<@${u.id}>`).join(' ') + ' look')
  check('mentioning 5 people at once trips it', 'SPAM_LIMIT', many.code)
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/members/${A.id}/timeout`)
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { spamLimits: false })
  const many2 = await post(A, [O, Mo, B, C, X].map((u) => `<@${u.id}>`).join(' ') + ' again')
  check('spam limits can be turned off', true, many2.success)
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { spamLimits: true })
  await query(`delete from reports where server_id = $1`, [serverId])

  // ------------------------------------------------------------ reports (3.47, 4.7)
  const bad = await post(C, 'you are all idiots')
  const report = (who, body) => http(who.cookie, 'POST', '/api/reports', body)
  check('reporting a message', [201, 'server'], Object.values(await report(A, { messageId: bad.messageId, reason: 'harassment', details: 'Third time today' }).then((r) => [r.status, r.json.to])))
  check('someone else reporting it joins the same report', 201, (await report(B, { messageId: bad.messageId, reason: 'harassment' })).status)
  check('not your own message', 400, (await report(C, { messageId: bad.messageId, reason: 'spam' })).status)
  check('not one you can’t see', 404, (await report(Ad, { messageId: bad.messageId, reason: 'spam' })).status)
  check('a reason from the list', 400, (await report(A, { messageId: bad.messageId, reason: 'rude' })).status)
  check('reporting a person from the server', 201, (await report(A, { userId: C.id, serverId, reason: 'harassment' })).status)
  const queue = await http(Mo.cookie, 'GET', `/api/servers/${serverId}/reports`)
  const msgReport = queue.json.reports.find((r) => r.kind === 'message')
  check('moderators see the queue', [200, 2, 2, 'you are all idiots', ['Alex Safe', 'Bea Safe']],
    [queue.status, queue.json.open, queue.json.reports.length, msgReport?.message.content, msgReport?.reporters.map((r) => r.name)])
  check('the details come along', 'Third time today', msgReport.reporters[0].details)
  check('members don’t see it', 404, (await http(A.cookie, 'GET', `/api/servers/${serverId}/reports`)).status)
  check('nor the person reported', 404, (await http(C.cookie, 'GET', `/api/servers/${serverId}/reports`)).status)
  check('Instance admin doesn’t, until it’s passed on', false, (await http(Ad.cookie, 'GET', '/api/instance/reports')).json.reports.some((r) => r.id === msgReport.id))
  check('passing one on', 204, (await http(Mo.cookie, 'POST', `/api/reports/${msgReport.id}/pass-up`)).status)
  check('now Instance admin sees it', true, (await http(Ad.cookie, 'GET', '/api/instance/reports')).json.reports.some((r) => r.id === msgReport.id && r.passedUp))
  check('the moderators still see it, marked', true, (await http(Mo.cookie, 'GET', `/api/servers/${serverId}/reports`)).json.reports.find((r) => r.id === msgReport.id).passedUp)
  check('a member can’t close it', 404, (await http(A.cookie, 'POST', `/api/reports/${msgReport.id}/resolve`, { outcome: 'acted' })).status)
  check('closing it, acted on', 204, (await http(Mo.cookie, 'POST', `/api/reports/${msgReport.id}/resolve`, { outcome: 'acted' })).status)
  check('only once', 409, (await http(Ad.cookie, 'POST', `/api/reports/${msgReport.id}/resolve`, { outcome: 'dismissed' })).status)
  const aNotices = (await http(A.cookie, 'GET', '/api/users/me/notices')).json.notices
  check('each reporter hears it was reviewed, not what was done', [1, `Your report about a message in #${'chat'} was reviewed, and action was taken.`],
    [aNotices.length, aNotices[0]?.text])
  check('Bea too', 1, (await http(B.cookie, 'GET', '/api/users/me/notices')).json.notices.length)
  check('the person reported hears nothing', 0, (await http(C.cookie, 'GET', '/api/users/me/notices')).json.notices.length)
  await http(A.cookie, 'POST', '/api/users/me/notices/seen', { ids: aNotices.map((n) => n.id) })
  check('seen, it goes', 0, (await http(A.cookie, 'GET', '/api/users/me/notices')).json.notices.length)
  const closedList = (await http(Mo.cookie, 'GET', `/api/servers/${serverId}/reports?status=closed`)).json
  check('closed ones are kept, and counted', [1, 1], [closedList.reports.length, closedList.closed])

  // A DM goes to Instance admin (6.12).
  const dm = (await http(A.cookie, 'POST', '/api/dms', { userId: C.id })).json.channelId
  const dmSockA = s[A.id], dmSockC = s[C.id]
  await emit(dmSockA, 'channel:join', { channelId: dm }); await emit(dmSockC, 'channel:join', { channelId: dm })
  const dmMsg = await post(C, 'log off forever', dm)
  check('reporting a DM goes to Instance admin', [201, 'instance'], Object.values(await report(A, { messageId: dmMsg.messageId, reason: 'harassment' }).then((r) => [r.status, r.json.to])))
  const adminQueue = (await http(Ad.cookie, 'GET', '/api/instance/reports')).json
  const dmReport = adminQueue.reports.find((r) => r.message?.id === dmMsg.messageId)
  check('Admins with Handle reports see it', ['a message in a DM', 'log off forever'], [dmReport?.message.where, dmReport?.message.content])
  check('someone without it can’t', 403, (await http(Mo.cookie, 'GET', '/api/instance/reports')).status)
  check('dismissing it', 204, (await http(Ad.cookie, 'POST', `/api/reports/${dmReport.id}/resolve`, { outcome: 'dismissed' })).status)
  check('the reporter hears no action was needed', true, (await http(A.cookie, 'GET', '/api/users/me/notices')).json.notices.some((n) => /DM was reviewed. No action was needed/.test(n.text)))

  // ------------------------------------------------------------ Clear all (0.9.14)
  // GET says how many wait behind the 20 it gives; Clear all marks every one seen, a held message's aside.
  const waitingFor = async (who) => (await http(who.cookie, 'GET', '/api/users/me/notices')).json
  const othersBefore = (await waitingFor(A)).notices.length
  await query(`insert into user_notices (user_id, kind, text) select $1, 'report-reviewed', 'Filler ' || g from generate_series(1, 22) g`, [B.id])
  await query(`insert into user_notices (user_id, kind, text, data) values ($1, 'held', 'A moderator didn’t post your message in #chat.', $2)`, [B.id, { channelName: 'chat', content: 'my words', note: null, sentAt: new Date().toISOString(), dropped: false }])
  let bWaiting = await waitingFor(B)
  check('the oldest 20, and how many more', [20, true], [bWaiting.notices.length, bWaiting.more >= 3])
  check('Clear all needs all: true, nothing else', [400, 400], [(await http(B.cookie, 'POST', '/api/users/me/notices/seen', { all: 'yes' })).status, (await http(B.cookie, 'POST', '/api/users/me/notices/seen', {})).status])
  check('Clear all', 204, (await http(B.cookie, 'POST', '/api/users/me/notices/seen', { all: true })).status)
  bWaiting = await waitingFor(B)
  check('…leaves only the held message’s notice, with its words', [1, 'held', 'my words', 0], [bWaiting.notices.length, bWaiting.notices[0]?.kind, bWaiting.notices[0]?.held?.content, bWaiting.more])
  check('…and touches nobody else’s', othersBefore, (await waitingFor(A)).notices.length)
  await http(B.cookie, 'POST', '/api/users/me/notices/seen', { ids: bWaiting.notices.map((n) => n.id) })

  // ------------------------------------------------------------ notices about the same thing (0.9.14)
  // A setting locked, unlocked and locked again leaves one waiting, the newest; the live notice names those it replaced.
  const second = (await http(O.cookie, 'POST', '/api/servers', { name: `Safe second ${T}` })).json.server.id
  extraServers.push(second)
  const heardO = []
  s[O.id].on('user:notice', (n) => heardO.push(n))
  await query(`update user_notices set seen_at = now() where user_id = $1 and seen_at is null`, [O.id])
  const lockIt = (sid, key, value = {}) => http(Ad.cookie, 'PUT', '/api/instance/locks', { serverId: sid, key, value })
  const unlockIt = (sid, key) => http(Ad.cookie, 'DELETE', `/api/instance/locks/${key}?serverId=${sid}`)
  const heardUntil = async (n) => { for (let i = 0; i < 30 && heardO.length < n; i++) await sleep(100) }
  check('lock, unlock, lock one setting', [200, 200, 200], [(await lockIt(serverId, 'icon')).status, (await unlockIt(serverId, 'icon')).status, (await lockIt(serverId, 'icon')).status])
  await heardUntil(3)
  let waitingO = (await waitingFor(O)).notices.filter((n) => n.kind === 'settings-locked')
  check('…leaves one waiting: the newest', [1, true], [waitingO.length, /locked a setting of Safe .*: the icon/.test(waitingO[0]?.text ?? '')])
  check('…the older two are kept, marked seen', [3, 2], await query(`select count(*)::int n, count(seen_at)::int seen from user_notices where user_id = $1 and kind = 'settings-locked'`, [O.id]).then(([r]) => [r.n, r.seen]))
  check('…and each live notice named the one it replaced', [undefined, [heardO[0]?.id], [heardO[1]?.id]], heardO.slice(0, 3).map((n) => n.replaces))
  check('…which was the one waiting before it', waitingO[0]?.id, heardO[2]?.id)
  await lockIt(second, 'icon')
  await lockIt(serverId, 'name', { name: `Safe ${T}` })
  await heardUntil(5)
  waitingO = (await waitingFor(O)).notices.filter((n) => n.kind === 'settings-locked')
  check('another server, or another setting, doesn’t replace it', [3, undefined, undefined], [waitingO.length, heardO[3]?.replaces, heardO[4]?.replaces])
  await unlockIt(serverId, 'icon'); await unlockIt(second, 'icon'); await unlockIt(serverId, 'name')

  // A report reviewed is never folded into another: each is its own report.
  const twice = [await post(C, 'idiots, all of you'), await post(C, 'still idiots')]
  for (const m of twice) await report(A, { messageId: m.messageId, reason: 'harassment' })
  await query(`update user_notices set seen_at = now() where user_id = $1 and seen_at is null`, [A.id])
  const open2 = (await http(Mo.cookie, 'GET', `/api/servers/${serverId}/reports`)).json.reports.filter((r) => twice.some((m) => m.messageId === r.message?.id))
  for (const r of open2) await http(Mo.cookie, 'POST', `/api/reports/${r.id}/resolve`, { outcome: 'dismissed' })
  check('two reports reviewed: two notices waiting', [2, 2], [open2.length, (await waitingFor(A)).notices.filter((n) => n.kind === 'report-reviewed').length])

  // ------------------------------------------------------------ Confirm it's you before a passkey (5.16)
  // (its own sessions' marks only, 0.10.0 K3: every account's went, and a suite beside it lost its Confirm it's you)
  await notConfirmed(A)
  const options = await http(A.cookie, 'GET', '/api/auth/passkey/generate-register-options')
  check('adding a passkey asks you to confirm it’s you first', [403, 'CONFIRM_FIRST'], [options.status, options.json?.code])
  check('a wrong password doesn’t confirm', 400, (await http(A.cookie, 'POST', '/api/users/me/reauth', { password: 'nope' })).status)
  check('your password does', 204, (await http(A.cookie, 'POST', '/api/users/me/reauth', { password: PASSWORD })).status)
  const opts2 = await http(A.cookie, 'GET', '/api/auth/passkey/generate-register-options')
  check('then the browser gets its challenge', [200, true], [opts2.status, !!opts2.json?.challenge])

  // ------------------------------------------------------------ Download your data (5.17)
  const homeCards = { order: ['live', 'dms'], hidden: ['themes'] }
  await http(A.cookie, 'PUT', '/api/users/me/home-cards', homeCards)
  const start = await http(A.cookie, 'POST', '/api/users/me/export')
  check('asking for your data', [202, 'making'], [start.status, start.json.export.status])
  check('one at a time', 409, (await http(A.cookie, 'POST', '/api/users/me/export')).status)
  let status = 'making'
  for (let i = 0; i < 60 && status === 'making'; i++) { await sleep(500); status = (await http(A.cookie, 'GET', '/api/users/me/export')).json.export.status }
  check('it’s made in the background', 'ready', status)
  const zipRes = await fetch(`${BASE}/api/users/me/export/download`, { headers: { Cookie: A.cookie, Origin: 'http://localhost:5173' } })
  const bytes = new Uint8Array(await zipRes.arrayBuffer())
  check('a zip, for you', [200, 'application/zip', true], [zipRes.status, zipRes.headers.get('content-type'), /attachment; filename=".*-data-.*\.zip"/.test(zipRes.headers.get('content-disposition'))])
  const files = unzipSync(bytes)
  const names = Object.keys(files)
  const profile = JSON.parse(strFromU8(files['profile.json']))
  const serverFile = names.find((n) => n.startsWith('servers/'))
  const dmFile = names.find((n) => n.startsWith('dms/'))
  check('with your profile, a README, your server messages and your DMs', [true, 'Alex Safe', true, true],
    [names.includes('README.txt'), profile.name, !!serverFile, !!dmFile])
  check('your settings include Home’s cards (0.9.14): your order and the ones you pushed away', homeCards, profile.settings?.homeCards)
  const yours = JSON.parse(strFromU8(files[serverFile])).yourMessages.map((m) => m.content)
  check('only your own messages in servers', [true, false], [yours.includes('back again'), yours.includes('hello from Bea')])
  const convo = JSON.parse(strFromU8(files[dmFile])).messages
  check('DMs with both sides', true, convo.some((m) => m.from === 'Cy Safe' && m.content === 'log off forever'))
  check('someone else can’t download yours', 404, (await http(B.cookie, 'GET', '/api/users/me/export/download')).status)
  check('one a day', 429, (await http(A.cookie, 'POST', '/api/users/me/export')).status)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const sock of sockets) sock.disconnect()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const id of extraServers) await http(O.cookie, 'DELETE', `/api/servers/${id}`)
  await query(`delete from data_exports where user_id = any($1)`, [users.map((u) => u.id)])
  for (const u of users) await deleteAccount(u)
  redis.disconnect()
}
await finish()
