// Keeping servers safe, the second round (0.9.12), the rest: filters over
// names and titles, webhooks, a raid and what turns newcomers away, bans
// with a length, deleting one person's recent messages, age-restricted
// channels, and the instance's own filters, lists and scam sites.
import {
  check, finish, http, signUp, signIn, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep, setRank, T, ORIGIN, BASE, seededRole } from './helpers.mjs'

const P = 'it-keep2'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Keep Owner'), Mo = await signUp(P, 'mod', 'Keep Mod'), A = await signUp(P, 'a', 'Rafe Keep'), B = await signUp(P, 'b', 'Ines Keep'),
  Ad = await signUp(P, 'admin', 'Keep Admin')
const users = [O, Mo, A, B, Ad]
const sockets = []
let serverId
const WORD = `blargzonk${T}`
try {
  await setRank(Ad.id, 'admin')
  Ad.cookie = (await signIn(Ad.email)).cookie
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: `Keep2 ${T}` })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`
  const general = created.defaultChannelId
  await joinByInvite(O, serverId, Mo, A, B)
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  await http(O.cookie, 'PUT', `${base}/roles/${seededRole(roles, 'proctor').id}/members/${Mo.id}`)
  const swap = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'swap-meet', type: 'text' })).json.channel
  const help = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'help', type: 'forum' })).json.channel
  const wiki = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'wiki', type: 'pages' })).json.channel
  await query(`update server_members set joined_at = now() - interval '2 hours' where server_id = $1`, [serverId])
  await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: false })
  const s = {}
  for (const u of [O, Mo, A, B]) { s[u.id] = await connect(u); sockets.push(s[u.id]); for (const c of [general, swap.id, help.id]) await emit(s[u.id], 'channel:join', { channelId: c }) }
  const post = (u, content, channelId = general, more = {}) => emit(s[u.id], 'message:send', { channelId, content, nonce: crypto.randomUUID(), ...more })
  const filter = (body) => http(O.cookie, 'POST', `${base}/filters`, body)
  const safety = async (who = O) => (await http(who.cookie, 'GET', `${base}/safety`)).json
  const patch = (body, who = O) => http(who.cookie, 'PATCH', `${base}/safety`, body)

  // ------------------------------------------------------------ every kind of text
  await filter({ name: 'Selling', words: ['paypal me', 'for sale'], report: true })
  const holding = (await filter({ name: 'Scam talk', words: ['free nitro'], action: 'hold' })).json.filter
  let r = await http(A.cookie, 'PUT', `${base}/profiles/me`, { nickname: 'Rafe · paypal me' })
  check('a nickname is read', [403, 'WORD_FILTER', true], [r.status, r.json.code, /This nickname can’t be used: Keep2 .* doesn’t allow “paypal me”/.test(r.json.message)])
  r = await http(A.cookie, 'PUT', `${base}/profiles/me`, { nickname: 'Rafe', bio: 'Everything I own is for sale' })
  check('…and a server profile', [403, true], [r.status, /This profile can’t be used/.test(r.json.message)])
  r = await http(A.cookie, 'PUT', `${base}/profiles/me`, { nickname: 'free nitro guy' })
  check('a name can’t wait for a moderator: a holding filter refuses it', [403, true], [r.status, /holds “free nitro” for a moderator, and this nickname can’t wait for one/.test(r.json.message)])
  check('a fine nickname is fine', 200, (await http(A.cookie, 'PUT', `${base}/profiles/me`, { nickname: 'Rafe the Router' })).status)
  r = await http(Mo.cookie, 'PUT', `${base}/profiles/${A.id}`, { nickname: 'paypal me Rafe' })
  check('a nickname a moderator gives is read too', 403, r.status)
  check('what was refused and reported is in the queue', true, (await query(`select 1 from reports where server_id = $1 and kind = 'filter' and target_user_id = $2`, [serverId, A.id])).length >= 2)

  const soon = new Date(Date.now() + 86_400_000).toISOString()
  r = await http(O.cookie, 'POST', `${base}/events`, { name: 'Tool swap: everything for sale', kind: 'place', place: 'The shop', startsAt: soon })
  check('an event’s name is read', [403, 'WORD_FILTER'], [r.status, r.json.code])
  r = await http(O.cookie, 'POST', `${base}/events`, { name: 'Tool swap', description: 'Bring cash, or paypal me', kind: 'place', place: 'The shop', startsAt: soon })
  check('…and its description', 403, r.status)
  const event = await http(O.cookie, 'POST', `${base}/events`, { name: 'Tool swap', kind: 'place', place: 'The shop', startsAt: soon })
  check('a fine event is made', 201, event.status)
  check('…and can’t be renamed into a filtered word', 403, (await http(O.cookie, 'PATCH', `${base}/events/${event.json.event.id}`, { name: 'Free nitro night' })).status)

  const forumPost = await post(A, 'the fence drifts 2 mm', help.id, { title: 'How do I fix the fence' })
  r = await http(A.cookie, 'PATCH', `${base}/channels/${help.id}/posts/${forumPost.messageId}`, { title: 'Fence for sale' })
  check('a forum post’s new title is read', [403, 'WORD_FILTER'], [r.status, r.json.code])
  r = await http(O.cookie, 'POST', `/api/channels/${wiki.id}/pages`, { title: 'Price list', content: 'Everything here is for sale.' })
  check('a page is read', [403, 'WORD_FILTER'], [r.status, r.json.code])
  const page = await http(O.cookie, 'POST', `/api/channels/${wiki.id}/pages`, { title: 'Shop rules', content: 'Sweep up.' })
  check('a fine page is made', 201, page.status)
  r = await http(O.cookie, 'PUT', `/api/channels/${wiki.id}/pages/${page.json.page.id}`, { title: 'Shop rules', content: 'Sweep up. Or paypal me.', baseVersion: page.json.page.version })
  check('…and a saved one', 403, r.status)

  // a webhook follows them like a person does
  const hook = (await http(O.cookie, 'POST', `${base}/channels/${general}/webhooks`, { name: 'Builds' })).json.webhook
  const call = (content) => fetch(hook.url.replace(ORIGIN, BASE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) })
  check('a webhook posts', 201, (await call('build 41 passed')).status)
  const refusedHook = await call('build 42: chair for sale')
  check('…but not a filtered word', [403, 'WORD_FILTER'], [refusedHook.status, (await refusedHook.json()).code])
  check('…and what would be held is refused: a webhook can’t wait', 403, (await call('free nitro with build 43')).status)
  await http(O.cookie, 'DELETE', `${base}/filters/${holding.id}`)

  // ------------------------------------------------------------ a raid
  // The joins that set this server up were counted too: start the count afresh.
  const { createRequire } = await import('node:module')
  const { REPO, envVar } = await import('./helpers.mjs')
  const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
  const redis = new Redis(envVar('REDIS_URL'))
  await redis.del(`raid:joiners:${serverId}`)
  check('the numbers a raid is judged by need Manage server', 403, (await patch({ raid: { joins: 3 } }, Mo)).status)
  let set = await patch({ raid: { joins: 3, seconds: 60, autoLockdown: false, liftMinutes: 30, ageGate: 'never', ageMinutes: 1440 } })
  check('three joins in a minute is a raid here', [200, 3, false], [set.status, set.json.raid.joins, set.json.raid.autoLockdown])
  const heard = []
  s[Mo.id].on('server:safety', (e) => heard.push(e))
  const notices = []
  s[Mo.id].on('user:notice', (n) => notices.push(n))
  const raiders = []
  for (const tag of ['r1', 'r2', 'r3', 'r4', 'r5']) raiders.push(await signUp(P, tag, `Raider ${tag}`))
  users.push(...raiders)
  const invite = (await http(O.cookie, 'POST', `${base}/invites`, {})).json.invite
  const join = (u, code = invite.code) => http(u.cookie, 'POST', `/api/invites/${code}/accept`)
  await join(raiders[0]); await join(raiders[1])
  check('two joins: nothing yet', null, (await safety(Mo)).raidAlert)
  await join(raiders[2])
  await sleep(300)
  let now = await safety(Mo)
  check('the third is a raid: the moderators’ page says so', [3, 60, null], [now.raidAlert?.count, now.raidAlert?.seconds, now.lockedDownAt])
  check('…their tabs hear it', true, heard.some((e) => e.raidAlert?.count === 3))
  check('…and those away get a notice', true, notices.some((n) => n.kind === 'raid' && /3 people joined .* That looks like a raid/.test(n.text)))
  check('once a burst: a fourth join only raises the count', [200, 4], [(await join(raiders[3])).status, (await sleep(200), (await safety(Mo)).raidAlert?.count)])
  const who = await http(Mo.cookie, 'GET', `${base}/safety/raid`)
  check('who joined, and by which invite', [200, 4, invite.code, 4], [who.status, who.json.joiners.length, who.json.invites[0]?.code, who.json.invites[0]?.joined])
  check('…each with how old the account is', true, who.json.joiners.every((j) => Date.parse(j.accountCreatedAt) > Date.now() - 600_000 && j.invite === invite.code))
  check('a member can’t look', 403, (await http(A.cookie, 'GET', `${base}/safety/raid`)).status)
  check('“Not a raid” puts the alert away', [200, null], await patch({ raidAlert: false }, Mo).then((x) => [x.status, x.json.raidAlert]))

  // locking down by itself
  await query(`update servers set raid_at = null, raid_count = 0 where id = $1`, [serverId])
  await redis.del(`raid:joiners:${serverId}`)
  await patch({ raid: { joins: 3, seconds: 60, autoLockdown: true, liftMinutes: 30, ageGate: 'never', ageMinutes: 1440 } })
  for (const u of raiders.slice(0, 4)) await http(O.cookie, 'DELETE', `${base}/members/${u.id}`)
  for (const u of raiders.slice(0, 3)) await join(u)
  await sleep(300)
  now = await safety(Mo)
  check('with that on, the server locks down by itself, for its 30 minutes', [true, null, true], [!!now.lockedDownAt, now.lockedDownBy, Date.parse(now.lockedDownUntil) > Date.now() + 25 * 60_000])
  r = await join(raiders[3])
  check('…and the next newcomer is turned away', 423, r.status)
  const preview = await http(raiders[3].cookie, 'GET', `/api/invites/${invite.code}`)
  check('…the invite says so', true, preview.json.lockedDown)
  check('in the audit log, as the server’s own doing', 1, (await query(`select 1 from audit_log where server_id = $1 and action = 'server.lockdown' and actor_id is null and details->>'auto' = 'true'`, [serverId])).length)
  await query(`update servers set locked_down_until = now() - interval '1 minute' where id = $1`, [serverId])
  check('when its time is up it no longer holds', [null, 200], [(await safety(Mo)).lockedDownAt, (await join(raiders[3])).status])
  check('a moderator lifts a lockdown, and the alert goes with it', [200, null, null], await patch({ lockdown: false }, Mo).then((x) => [x.status, x.json.lockedDownAt, x.json.raidAlert]))
  await redis.del(`raid:joiners:${serverId}`)

  // one person leaving and joining again is one person (0.10.0, S28): until then each join counted, so one account
  // made a raid alone, and a lockdown where it locks down by itself
  await patch({ raid: { joins: 3, seconds: 60, autoLockdown: true, liftMinutes: 30, ageGate: 'never', ageMinutes: 1440 } })
  const leave = (u) => http(u.cookie, 'DELETE', `${base}/leave`)
  const churn = raiders[0]
  const rounds = []
  // (the rejoin limit, where limits are on, is put aside here: it's tried below)
  for (let i = 0; i < 10; i++) rounds.push((await leave(churn)).status, (await redis.del(`limit:rejoin:${serverId}:${churn.id}`), (await join(churn)).status))
  await sleep(300)
  now = await safety(Mo)
  check('one account leaving and joining ten times in a minute', true, rounds.every((st) => st === 200 || st === 204))
  check('…is no raid and no lockdown', [null, null], [now.raidAlert, now.lockedDownAt])
  for (const u of raiders.slice(1, 3)) { await leave(u); await redis.del(`limit:rejoin:${serverId}:${u.id}`); await join(u) }
  await sleep(300)
  now = await safety(Mo)
  check('three different people joining still make one', [3, true], [now.raidAlert?.count, !!now.lockedDownAt])
  check('…and the alert is lifted with the lockdown', [200, null], await patch({ lockdown: false }, Mo).then((x) => [x.status, x.json.lockedDownAt]))
  await redis.del(`raid:joiners:${serverId}`)
  // joining the same server again and again is limited (only where RATE_LIMITS is on): five an hour, a person and a server
  await leave(churn)
  await redis.set(`limit:rejoin:${serverId}:${churn.id}`, 5, 'EX', 3600)
  r = await join(churn)
  if (r.status === 200) console.log('(rate limits are off on this server: the rejoin limit’s checks are skipped)')
  else {
    check('a sixth join of one server within the hour waits, and is told so', [429, true], [r.status, /a lot at once/.test(r.json?.message ?? '')])
    await leave(raiders[1])
    check('someone else leaving and joining again joins as ever', 200, (await join(raiders[1])).status)
    await redis.del(`limit:rejoin:${serverId}:${churn.id}`)
    check('once the hour is up, they join', 200, (await join(churn)).status)
  }
  await redis.del(`limit:rejoin:${serverId}:${churn.id}`, `raid:joiners:${serverId}`)
  if (r.status !== 200) await join(churn)

  // the account-age gate
  await patch({ raid: { joins: 50, seconds: 60, autoLockdown: false, liftMinutes: 30, ageGate: 'always', ageMinutes: 1440 } })
  r = await join(raiders[4])
  check('an account newer than a day is turned away, and told when it can join', [423, 'ACCOUNT_TOO_NEW', true], [r.status, r.json.code, Date.parse(r.json.until) > Date.now() + 23 * 3_600_000])
  check('…the invite says when', true, !!(await http(raiders[4].cookie, 'GET', `/api/invites/${invite.code}`)).json.tooNewUntil)
  const signedOut = (await http('', 'GET', `/api/invites/${invite.code}`)).json
  check('signed out, the invite says sign-ups are paused, and still lets someone with an account sign in', [true, false], [signedOut.newAccountsPaused, signedOut.lockedDown])
  await query(`update "user" set created_at = now() - interval '2 days' where id = $1`, [raiders[4].id])
  check('an older account joins', 200, (await join(raiders[4])).status)
  await http(O.cookie, 'DELETE', `${base}/members/${raiders[4].id}`)
  await query(`update "user" set created_at = now() where id = $1`, [raiders[4].id])
  await patch({ raid: { joins: 50, seconds: 60, autoLockdown: false, liftMinutes: 30, ageGate: 'raid', ageMinutes: 1440 } })
  check('“for an hour after a raid”: with no raid, the gate is open', 200, (await join(raiders[4])).status)
  await http(O.cookie, 'DELETE', `${base}/members/${raiders[4].id}`)
  await query(`update servers set raid_at = now() - interval '10 minutes' where id = $1`, [serverId])
  check('…and closed in the hour after one', 423, (await join(raiders[4])).status)
  await query(`update servers set raid_at = now() - interval '2 hours' where id = $1`, [serverId])
  check('…then open again', 200, (await join(raiders[4])).status)
  await patch({ raid: { joins: 50, seconds: 60, autoLockdown: false, liftMinutes: 30, ageGate: 'never', ageMinutes: 1440 }, raidAlert: false })
  redis.disconnect()

  // ------------------------------------------------------------ deleting one person's recent messages
  const ids = []
  for (const [text, ch] of [['ad one', general], ['ad two', general], ['ad three', swap.id]]) ids.push((await post(A, text, ch)).messageId)
  const top = await post(B, 'a thread')
  ids.push((await post(A, 'ad in a thread', general, { parentId: top.messageId })).messageId)
  const old = (await post(A, 'from last week')).messageId
  await query(`update messages set created_at = now() - interval '3 days' where id = $1`, [old])
  await http(O.cookie, 'PUT', `${base}/channels/${swap.id}/moderators/${B.id}`)
  const count = (who, q) => http(who.cookie, 'GET', `${base}/members/${A.id}/recent-messages?${q}`)
  check('a member can’t', 403, (await count(raiders[4], 'hours=24')).status)
  r = await count(Mo, 'hours=24')
  check('a moderator sees how many, channel by channel', [200, true, 2], [r.status, r.json.count >= 5, r.json.channels.length >= 2 ? 2 : r.json.channels.length])
  r = await count(B, 'hours=24')
  check('a channel’s moderator reaches only that channel; the rest is counted as elsewhere', [1, true], [r.json.count, r.json.elsewhere >= 4])
  check('…and not another channel', 403, (await count(B, `hours=24&channelId=${general}`)).status)
  const gone = []
  s[B.id].on('message:deleted', (m) => gone.push(m.id))
  r = await http(B.cookie, 'POST', `${base}/members/${A.id}/delete-messages`, { hours: 24 })
  check('they delete what they reach', [200, 1], [r.status, r.json.deleted])
  r = await http(Mo.cookie, 'POST', `${base}/members/${A.id}/delete-messages`, { hours: 24, channelId: general })
  await sleep(200)
  check('one channel only', [200, true], [r.status, r.json.deleted >= 3])
  check('…everyone’s tabs hear each one go', true, ids.every((id) => gone.includes(id)))
  check('…the thread reply too, and older messages stay', [true, false], [(await query(`select deleted_at is not null as d from messages where id = $1`, [ids[3]]))[0].d, (await query(`select deleted_at is not null as d from messages where id = $1`, [old]))[0].d])
  check('nobody deletes the Master’s messages all at once', 403, (await http(Mo.cookie, 'POST', `${base}/members/${O.id}/delete-messages`, { hours: 24 })).status)
  check('…nor those of someone ranked as high: a moderator can’t count another moderator’s', 403, await (async () => {
    await http(O.cookie, 'PUT', `${base}/roles/${seededRole(roles, 'proctor').id}/members/${B.id}`)
    const status = (await count(Mo, 'hours=24')).status === 200 ? (await http(Mo.cookie, 'GET', `${base}/members/${B.id}/recent-messages?hours=24`)).status : 0
    await http(O.cookie, 'DELETE', `${base}/roles/${seededRole(roles, 'proctor').id}/members/${B.id}`)
    return status
  })())
  check('your own go one at a time', 400, (await http(Mo.cookie, 'POST', `${base}/members/${Mo.id}/delete-messages`, { hours: 24 })).status)
  check('in the audit log, with the count', true, (await query(`select details from audit_log where server_id = $1 and action = 'member.messages-deleted'`, [serverId])).length >= 2)

  // ------------------------------------------------------------ a ban with a length
  await post(A, 'one more ad'); await post(A, 'and another', swap.id)
  const until = new Date(Date.now() + 7 * 86_400_000).toISOString()
  check('a ban can’t end in the past', 400, (await http(O.cookie, 'PUT', `${base}/bans/${A.id}`, { expiresAt: new Date(Date.now() - 1000).toISOString() })).status)
  const removed = []
  s[A.id].on('server:removed', (e) => removed.push(e))
  r = await http(O.cookie, 'PUT', `${base}/bans/${A.id}`, { reason: 'Same ad in four channels', expiresAt: until, deleteHours: 24 })
  await sleep(200)
  check('a 7-day ban that also deletes the last day’s messages, in every channel', [200, true], [r.status, r.json.deleted >= 2])
  check('…the person is told when it ends', until, removed[0]?.expiresAt)
  let bans = (await http(O.cookie, 'GET', `${base}/bans`)).json.bans
  check('the bans list has its length', [1, until], [bans.length, bans[0]?.expiresAt])
  r = await join(A)
  check('an invite doesn’t work meanwhile, and says until when', [403, until], [r.status, r.json.banned?.expiresAt])
  check('…nor does the removal page forget', until, (await http(A.cookie, 'GET', `${base}/my-removal`)).json.removal?.expiresAt)
  const longer = new Date(Date.now() + 30 * 86_400_000).toISOString()
  check('its length can be changed', [200, longer], await http(O.cookie, 'PATCH', `${base}/bans/${A.id}`, { expiresAt: longer }).then((x) => [x.status, x.json.expiresAt]))
  check('…to for good', [200, null], await http(O.cookie, 'PATCH', `${base}/bans/${A.id}`, { expiresAt: null }).then((x) => [x.status, x.json.expiresAt]))
  await http(O.cookie, 'PATCH', `${base}/bans/${A.id}`, { expiresAt: until })
  await query(`update server_bans set expires_at = now() - interval '1 minute' where server_id = $1 and user_id = $2`, [serverId, A.id])
  check('past its length it’s over: off the list', 0, (await http(O.cookie, 'GET', `${base}/bans`)).json.bans.length)
  check('…and an invite works again', 200, (await join(A)).status)
  check('…with the end in the audit log, as nobody’s doing', 1, (await query(`select 1 from audit_log where server_id = $1 and action = 'member.ban-ended' and actor_id is null`, [serverId])).length)
  await query(`update server_members set joined_at = now() - interval '2 hours' where server_id = $1`, [serverId])
  await emit(s[A.id], 'channel:join', { channelId: general })

  // ------------------------------------------------------------ an age-restricted channel
  await post(B, 'grown-up shop talk', swap.id)
  check('marking a channel takes Manage channels', 403, (await http(A.cookie, 'PATCH', `${base}/channels/${swap.id}`, { ageRestricted: true })).status)
  r = await http(O.cookie, 'PATCH', `${base}/channels/${swap.id}`, { ageRestricted: true })
  check('a channel is marked 18 and over', [200, true], [r.status, r.json.channel.ageRestricted])
  const list = async (u) => (await http(u.cookie, 'GET', `${base}/channels`)).json.channels.find((c) => c.id === swap.id)
  let mine = await list(A)
  check('it stays in the list, with the question and nothing else', ['swap-meet', true, 'ask', '0', false], [mine.name, mine.ageRestricted, mine.gated, String(mine.permissions), mine.unread])
  check('its messages are closed', 404, (await http(A.cookie, 'GET', `${base}/channels/${swap.id}/messages`)).status)
  check('…to the Master too, until they answer', 404, (await http(O.cookie, 'GET', `${base}/channels/${swap.id}/messages`)).status)
  check('search doesn’t reach into it', 0, ((await http(A.cookie, 'GET', `${base}/search?q=grown-up`)).json.results ?? []).length)
  check('posting there is refused', false, (await post(A, 'hello?', swap.id)).success)
  const leak = []
  s[A.id].on('message:new', (m) => { if (m.channelId === swap.id) leak.push(m) })
  check('answering takes a yes or a no', 400, (await http(A.cookie, 'PUT', '/api/users/me/adult', {})).status)
  check('B says yes', [200, true], await http(B.cookie, 'PUT', '/api/users/me/adult', { adult: true }).then((x) => [x.status, x.json.adult]))
  await emit(s[B.id], 'channel:join', { channelId: swap.id })
  check('…and reads and posts', [200, true], [(await http(B.cookie, 'GET', `${base}/channels/${swap.id}/messages`)).status, (await post(B, 'more grown-up talk', swap.id)).success])
  await sleep(200)
  check('nothing of it reaches someone who hasn’t answered', 0, leak.length)
  check('…and search finds it for those who have', true, ((await http(B.cookie, 'GET', `${base}/search?q=grown-up`)).json.results ?? []).length >= 1)
  check('A says no', [200, false], await http(A.cookie, 'PUT', '/api/users/me/adult', { adult: false }).then((x) => [x.status, x.json.adult]))
  check('…and the channel says it stays closed', 'no', (await list(A)).gated)
  check('an answer is given once', 409, (await http(A.cookie, 'PUT', '/api/users/me/adult', { adult: true })).status)
  // bit: instance MANAGE_SAFETY refused
  check('clearing one takes Manage safety', 403, (await http(O.cookie, 'DELETE', `/api/instance/safety/adult/${A.id}`)).status)
  // bit: instance MANAGE_SAFETY granted
  check('an instance Admin clears it', 204, (await http(Ad.cookie, 'DELETE', `/api/instance/safety/adult/${A.id}`)).status)
  check('…and the question is asked again', 'ask', (await list(A)).gated)
  check('the Users page shows who has answered', true, (await http(Ad.cookie, 'GET', '/api/instance/users')).json.users.find((u) => u.id === B.id)?.adult)
  await http(O.cookie, 'PATCH', `${base}/channels/${swap.id}`, { ageRestricted: false })
  check('unmarked, it’s open to everyone again', 200, (await http(A.cookie, 'GET', `${base}/channels/${swap.id}/messages`)).status)

  // ------------------------------------------------------------ the instance's filters
  const inst = '/api/instance/safety'
  check('the page takes Manage safety', [403, 200], [(await http(O.cookie, 'GET', inst)).status, (await http(Ad.cookie, 'GET', inst)).status])
  const made = await http(Ad.cookie, 'POST', `${inst}/filters`, { name: `Keep2 ${T}`, words: [WORD], scope: 'only', channelIds: [general], action: 'refuse' })
  check('a filter of the instance reads everywhere, whatever it was sent', [201, true, 'all', 0], [made.status, made.json.filter?.instance, made.json.filter?.scope, made.json.filter?.channelIds.length])
  r = await post(B, `well ${WORD} to you`, swap.id)
  check('it is read in every server', [false, 'WORD_FILTER', 'instance', undefined], [r.success, r.code, r.limit?.whose, r.limit?.word])
  check('…and the sender isn’t told the word', true, /doesn’t allow a word in it/.test(r.error) && !r.error.includes(WORD))
  const seen = (await safety(Mo)).filters.find((f) => f.id === made.json.filter.id)
  check('a server sees that it applies, and how many words, not which', [true, 1, 0], [seen?.instance, seen?.wordCount, seen?.words.length])
  check('a server can’t change it', 404, (await http(O.cookie, 'PUT', `${base}/filters/${made.json.filter.id}`, { name: 'Mine now', words: [] })).status)
  check('…or delete it', 404, (await http(O.cookie, 'DELETE', `${base}/filters/${made.json.filter.id}`)).status)
  r = await http(B.cookie, 'PUT', `${base}/profiles/me`, { nickname: `Ines ${WORD}` })
  check('it reads names in every server', [403, true], [r.status, /doesn’t allow a word in it/.test(r.json.message)])
  r = await fetch(`${BASE}/api/auth/update-user`, { method: 'POST', headers: { cookie: B.cookie, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ name: `Ines ${WORD}` }) })
  check('…and an account’s own name', [400, 'WORD_FILTER'], [r.status, (await r.json()).code])

  // ready-made lists
  const page1 = (await http(Ad.cookie, 'GET', inst)).json
  const scam = page1.lists.find((l) => l.id === 'scam-phrases')
  check('the scam phrases list ships beside the app, with its source and licence', [true, true, true, false], [scam?.count > 40, !!scam?.source, !!scam?.licence, scam?.inUse])
  check('no image scanner is installed', false, page1.scanner.installed)
  check('a server’s Manage server sees the lists it can start from', true, (await http(O.cookie, 'GET', `${base}/filters/lists`)).json.lists.some((l) => l.id === 'scam-phrases'))
  const fromList = await http(O.cookie, 'POST', `${base}/filters`, { name: 'Scam phrases', words: ['my own addition'], action: 'hold', fromList: 'scam-phrases' })
  check('a server starts a filter from one', [201, scam.count + 1, 'scam-phrases'], [fromList.status, fromList.json.filter?.words.length, fromList.json.filter?.preset])
  check('…and its words hold', true, !!(await post(B, 'claim your fr33 n1tro', general)).held)
  check('a list that isn’t here', 404, (await http(O.cookie, 'POST', `${base}/filters`, { name: 'x', fromList: 'nope' })).status)
  await http(O.cookie, 'DELETE', `${base}/filters/${fromList.json.filter.id}`)
  const instList = await http(Ad.cookie, 'POST', `${inst}/filters`, { name: `Keep2 scam ${T}`, action: 'report', fromList: 'scam-phrases' })
  await query(`update filters set words = words - 'free nitro', preset_version = 'older' where id = $1`, [instList.json.filter.id])
  r = await http(Ad.cookie, 'GET', `${inst}/filters/${instList.json.filter.id}/list`)
  check('what a newer list would add is shown first', [200, ['free nitro'], 'older'], [r.status, r.json.added, r.json.was])
  r = await http(Ad.cookie, 'POST', `${inst}/filters/${instList.json.filter.id}/list`)
  check('…and added when asked', [200, scam.count], [r.status, r.json.filter.words.length])
  await http(Ad.cookie, 'DELETE', `${inst}/filters/${instList.json.filter.id}`)

  // as a file
  const exported = await http(Ad.cookie, 'GET', `${inst}/export`)
  const ours = exported.json.filters?.find((f) => f.name === `Keep2 ${T}`)
  check('an export carries words and what each filter does, and nothing else', [200, 'filters', [WORD], ['action', 'allowed', 'loose', 'name', 'report', 'timeoutMinutes', 'words']],
    [exported.status, exported.json.slandr, ours?.words, Object.keys(ours ?? {}).sort()])
  const file = JSON.stringify({ slandr: 'filters', version: 1, filters: [{ name: `Keep2 ${T}`, words: [WORD, `${WORD}two`, `${WORD}three`], action: 'refuse' }, { name: `Keep2 new ${T}`, words: [`${WORD}four`], action: 'hold' }] })
  r = await http(Ad.cookie, 'POST', `${inst}/import/preview`, { name: 'other-instance.json', content: file })
  check('a file is read before anything changes: what’s new, and what’s here already', [200, 'export', [1, 2], null],
    [r.status, r.json.kind, [r.json.filters[0].existing?.already, r.json.filters[0].existing?.fresh], r.json.filters[1].existing])
  r = await http(Ad.cookie, 'POST', `${inst}/import`, { name: 'other-instance.json', content: file })
  check('imported: the new words into the filter of that name, the new filter made', [200, 1, 1], [r.status, r.json.added, r.json.merged])
  check('…three words now', 3, r.json.safety.filters.find((f) => f.name === `Keep2 ${T}`)?.words.length)
  r = await http(Ad.cookie, 'POST', `${inst}/import/preview`, { name: `keep2-plain-${T}.txt`, content: `# a comment\n${WORD}five\nsome phrase*\n\nbad*word\n` })
  check('a plain list is one filter, named for the file; a line that isn’t a word is left out', [200, 'list', 2, `keep2 plain ${T}`], [r.status, r.json.kind, r.json.filters[0].count, r.json.filters[0].name])
  check('not a filters file', 400, (await http(Ad.cookie, 'POST', `${inst}/import/preview`, { name: 'x.json', content: '{"hello": 1}' })).status)

  // known scam sites
  check('a list is fetched over https only', 400, (await http(Ad.cookie, 'PUT', `${inst}/scam`, { url: 'http://lists.example.org/x.txt' })).status)
  check('an addition that isn’t a site', 400, (await http(Ad.cookie, 'PUT', `${inst}/scam`, { own: ['not a site'] })).status)
  const before = (await http(Ad.cookie, 'GET', inst)).json.scam
  r = await http(Ad.cookie, 'PUT', `${inst}/scam`, { enabled: true, own: [...before.own, `https://www.bit-barn-gift-${T}.example/claim`], never: before.never })
  check('the instance adds a site of its own, kept by its name', [200, true, true], [r.status, r.json.scam.enabled, r.json.scam.own.includes(`bit-barn-gift-${T}.example`)])
  await sleep(5200) // the list's setting is read afresh every five seconds
  check('a server that hasn’t asked isn’t checked against it', true, (await post(B, `free bits: bit-barn-gift-${T}.example/claim`)).success)
  set = await patch({ links: { invites: false, scam: true, sites: 'any', siteList: [], noLinkChannelIds: [], action: 'report', timeoutMinutes: 10, report: false, exemptRoleIds: roles.map((x) => x.id) } })
  check('the server’s Links page hears how many sites there are', true, set.json.scamList?.count >= 1)
  r = await post(Mo, `free bits: claim.bit-barn-gift-${T}.example/now`)
  check('a known scam site is refused whatever the rule says and whoever writes it, a name under it too', [false, 'LINK_RULE', 'scam'], [r.success, r.code, r.limit?.why])
  check('…and reported', 1, (await query(`select 1 from reports where server_id = $1 and kind = 'link' and snapshot->>'why' = 'scam'`, [serverId])).length)
  await http(Ad.cookie, 'PUT', `${inst}/scam`, { never: [...before.never, `bit-barn-gift-${T}.example`] })
  await sleep(5200)
  check('a site the instance never blocks passes', true, (await post(B, `it was fine after all: bit-barn-gift-${T}.example`)).success)
  await http(Ad.cookie, 'PUT', `${inst}/scam`, { enabled: before.enabled, own: before.own, never: before.never })
  check('in the audit log', true, (await query(`select 1 from audit_log where action like 'instance.%' and actor_id = $1`, [Ad.id])).length >= 5)
} finally {
  for (const so of sockets) so.close()
  await query(`delete from filters where server_id is null and (name like $1 or name like $2)`, [`Keep2%${T}`, `keep2 plain ${T}`])
  if (serverId) await query(`delete from servers where name like $1`, [`Keep2%${T}`])
  for (const u of users) await deleteAccount(u)
}
await finish()
