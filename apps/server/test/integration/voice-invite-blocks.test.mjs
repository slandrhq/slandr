// Voice invitations and the DM rules (0.10.0 F5, S41): an invitation comes as a direct message, so it goes only where a
// message may. A block either way stops one (in a conversation they already have, as sending there; with none, as
// starting one), and so does having nothing that lets you start a conversation (held here by a lockdown join or a
// ban-evasion hold, with no friendship or other server in common), being a bot with no conversation yet (as
// POST /api/dms answers it), an unconfirmed email at verification 'everywhere' and About not yet accepted (as a
// message's send answers them). Refused before anything is made: no conversation, message, invitation, notification or
// toast. Invite's list leaves out whom it would refuse, and an invitation's toast isn't shown again from someone
// blocked since. Calls and rings across a block were already refused; they're measured beside it.
// Needs LiveKit's keys (LIVEKIT_*): the inviter is put in the call by LiveKit's webhook.
import { BASE, ORIGIN, check, cleanupLeftovers, connect, deleteAccount, finish, http, joinByInvite, listenAll, lkJoined, lkLeft, query, signUp, sleep } from './helpers.mjs'

const P = 'it-vinvblock'
if (!(await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled) {
  console.log('SKIP  voice is off (set LIVEKIT_API_KEY and LIVEKIT_API_SECRET, and run LiveKit)')
  await finish()
}
await cleanupLeftovers(P)

const users = []
const make = async (tag, name) => { const u = await signUp(P, tag, name); users.push(u); return u }
const sockets = []
const dmKey = (a, b) => [a.id, b.id].sort().join(':')
const asBot = async (token, method, path, body) => {
  const res = await fetch(BASE + path, { method, headers: { Origin: ORIGIN, 'Accept-Language': 'en', Authorization: `Bearer ${token}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  let json = null
  try { json = await res.json() } catch {}
  return { status: res.status, json }
}
// The instance settings this changes for a moment (verification, About), put back in finally
const [saved] = await query(`select email_enabled, email_verification, smtp_host, smtp_port, about, about_version from instance_settings where id = 1`)
let botOwner = null, botId = null

try {
  const O = await make('owner', 'Theo Owner'), O2 = await make('owner2', 'Wren Owner')
  // Ten pairs, as the finding's attack: 4 where the invitee blocked the inviter, 3 where the inviter blocked the
  // invitee, 3 where the inviter joined during a lockdown and shares nothing else with the invitee
  const inviters = [], invitees = []
  for (let i = 1; i <= 10; i++) { inviters.push(await make(`inv${i}`, `Inviter ${i}`)); invitees.push(await make(`tgt${i}`, `Invitee ${i}`)) }
  const [H, F, M, E, K, L, X1, X2, Q4, R4, G1, G2, G3] = [
    await make('honest', 'Hana Honest'), await make('friend', 'Fern Friend'), await make('member', 'Milo Member'), await make('existing', 'Esme Existing'),
    await make('k', 'Kit Before'), await make('l', 'Lou After'), await make('x1', 'Xia Caller'), await make('x2', 'Xavi Called'),
    await make('q4', 'Quin Lockdown'), await make('r4', 'Rae Lockdown'), await make('g1', 'Gus Group'), await make('g2', 'Gia Group'), await make('g3', 'Gil Group')]

  const workshop = (await http(O.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json.server.id
  const raidroom = (await http(O2.cookie, 'POST', '/api/servers', { name: 'Raidroom' })).json.server.id
  await joinByInvite(O, workshop, ...inviters.slice(0, 7), ...invitees.slice(0, 7), H, F, M, E, K, L, X1, X2, G1, G2, G3)
  await joinByInvite(O2, raidroom, ...inviters.slice(7), ...invitees.slice(7), Q4, R4)
  const hangout = (await http(O.cookie, 'POST', `/api/servers/${workshop}/channels`, { name: 'hangout', type: 'voice' })).json.channel.id
  const lounge = (await http(O2.cookie, 'POST', `/api/servers/${raidroom}/channels`, { name: 'lounge', type: 'voice' })).json.channel.id
  const invite = (who, them, serverId = workshop, channelId = hangout) =>
    http(who.cookie, 'POST', `/api/servers/${serverId}/channels/${channelId}/voice/invite`, { userId: them.id })
  const invitable = async (who, serverId = workshop, channelId = hangout) =>
    (await http(who.cookie, 'GET', `/api/servers/${serverId}/channels/${channelId}/voice/invitable`)).json.userIds ?? []
  const toasts = async (who) => (await http(who.cookie, 'GET', '/api/voice/invites')).json.invites ?? []

  // Friends, conversations from before, and the blocks
  await http(H.cookie, 'POST', '/api/friends/requests', { userId: F.id })
  await http(F.cookie, 'POST', `/api/friends/requests/${H.id}/accept`)
  check('Hana and Fern are friends', 1, (await query(`select count(*)::int as n from friends where user_id = $1 and friend_id = $2`, [H.id, F.id]))[0].n)
  const existingDm = (await http(H.cookie, 'POST', '/api/dms', { userId: E.id })).json.channelId
  const blockedDm = (await http(X1.cookie, 'POST', '/api/dms', { userId: X2.id })).json.channelId
  const q4Dm = (await http(Q4.cookie, 'POST', '/api/dms', { userId: R4.id })).json.channelId
  const group = (await http(G1.cookie, 'POST', '/api/dms/groups', { userIds: [G2.id, G3.id] })).json.channelId
  check('the conversations from before are there', [true, true, true, true], [!!existingDm, !!blockedDm, !!q4Dm, !!group])
  const block = (who, them) => http(who.cookie, 'PUT', `/api/friends/blocks/${them.id}`)
  const blocks = []
  for (let i = 0; i < 4; i++) blocks.push((await block(invitees[i], inviters[i])).status)
  for (let i = 4; i < 7; i++) blocks.push((await block(inviters[i], invitees[i])).status)
  blocks.push((await block(X2, X1)).status, (await block(G3, G1)).status)
  check('the blocks are made', Array(9).fill(204), blocks)

  // Everyone who invites is in a call; then the Raidroom locks down, its members having joined during the alert
  const sid = {}
  for (const u of [...inviters.slice(0, 7), H, K, X1]) sid[u.id] = (await lkJoined(hangout, u)).sid
  for (const u of [...inviters.slice(7), Q4]) sid[u.id] = (await lkJoined(lounge, u)).sid
  await query(`update servers set raid_at = now(), locked_down_at = now() where id = $1`, [raidroom])
  const inCall = (await http(O.cookie, 'GET', `/api/servers/${workshop}/voice`)).json.channels[hangout]?.map((p) => p.userId) ?? []
  const inLounge = (await http(O2.cookie, 'GET', `/api/servers/${raidroom}/voice`)).json.channels[lounge]?.map((p) => p.userId) ?? []
  check('the inviters are in their calls', [10, 4], [inCall.length, inLounge.length])

  // ------------------------------------------------------------ the attack: ten at once
  for (const u of invitees) { const s = await connect(u); listenAll(s); sockets.push(s) }
  const before = await Promise.all(inviters.map(async (u, i) => ({
    dms: (await query(`select count(*)::int as n from channels where dm_key = $1`, [dmKey(u, invitees[i])]))[0].n,
  })))
  const sent = await Promise.all(inviters.map((u, i) => (i < 7 ? invite(u, invitees[i]) : invite(u, invitees[i], raidroom, lounge))))
  await sleep(1000)
  console.log(`      ten invitations across a block or a lockdown: ${sent.map((r) => `${r.status}${r.json?.code ? ` ${r.json.code}` : ''}`).join(', ')}`)
  check('ten invitations across a block or a lockdown: ten refusals, as a message would be',
    Array(10).fill([403, 'BLOCKED', 'You can’t message them.']), sent.map((r) => [r.status, r.json?.code, r.json?.message]))
  const made = await Promise.all(inviters.map(async (u, i) => {
    const pair = [u.id, invitees[i].id]
    const [dms] = await query(`select count(*)::int as n from channels where dm_key = $1`, [dmKey(u, invitees[i])])
    const [msgs] = await query(`select count(*)::int as n from messages m join channels c on c.id = m.channel_id where c.dm_key = $1`, [dmKey(u, invitees[i])])
    const [vi] = await query(`select count(*)::int as n from voice_invites where inviter_id = $1 and invitee_id = $2`, pair)
    return [dms.n - before[i].dms, msgs.n, vi.n]
  }))
  console.log(`      made (new conversations, messages, invitations): ${JSON.stringify(made)}`)
  check('…no conversation, message or invitation made', Array(10).fill([0, 0, 0]), made)
  const heard = sockets.map((s) => s.heard.filter(([e]) => ['voice:invite', 'message:new', 'notification', 'channel:activity'].includes(e)).length)
  console.log(`      events heard by the ten invitees in a second: ${heard.join(', ')}`)
  check('…and no toast, message or notification reaches them (listened a second)', Array(10).fill(0), heard)
  check('a block in a conversation they already have stops one too, and nothing lands there',
    [403, 'BLOCKED', 0], [(await invite(X1, X2)).status, (await invite(X1, X2)).json.code, (await query(`select count(*)::int as n from messages where channel_id = $1`, [blockedDm]))[0].n])
  const lists = await Promise.all(inviters.map((u, i) => (i < 7 ? invitable(u) : invitable(u, raidroom, lounge)).then((ids) => ids.includes(invitees[i].id))))
  check('Invite\'s list leaves out each one it would refuse', Array(10).fill(false), lists)
  check('…and the blocked conversation\'s other person', false, (await invitable(X1)).includes(X2.id))

  // ------------------------------------------------------------ calls and rings across a block (already refused)
  const dmCall = await http(X1.cookie, 'POST', `/api/dms/${blockedDm}/call`, {})
  const dmCallBack = await http(X2.cookie, 'POST', `/api/dms/${blockedDm}/call`, {})
  check('a call in a blocked conversation, either way: refused', [[403, 'blocked'], [403, 'blocked']], [[dmCall.status, dmCall.json?.reason], [dmCallBack.status, dmCallBack.json?.reason]])
  const groupCall = await http(G1.cookie, 'POST', `/api/dms/${group}/call`, {})
  const rung = groupCall.json?.call?.ringing ?? []
  check('a group\'s call rings the others, not someone who blocked the caller', [200, true, false], [groupCall.status, rung.includes(G2.id), rung.includes(G3.id)])
  sid[G1.id] = (await lkJoined(group, G1)).sid
  const ringAgain = await http(G1.cookie, 'POST', `/api/dms/${group}/call/ring`, { userId: G3.id })
  const rungAfter = (await http(G1.cookie, 'GET', `/api/dms/${group}`)).json.call?.ringing ?? []
  check('…ringing them again does nothing', [204, false], [ringAgain.status, rungAfter.includes(G3.id)])

  // ------------------------------------------------------------ the honest uses beside it
  const hList = await invitable(H)
  check('Invite\'s list has the people they may message', [true, true, true], [F, M, E].map((u) => hList.includes(u.id)))
  const toFriend = await invite(H, F)
  check('a member invites a friend', 201, toFriend.status)
  const again = await invite(H, F)
  check('…and again while it is open: the same invitation', [200, toFriend.json.messageId], [again.status, again.json.messageId])
  check('a member invites a fellow member', 201, (await invite(H, M)).status)
  const intoExisting = await invite(H, E)
  check('…into the conversation they already have', [201, existingDm], [intoExisting.status, intoExisting.json.dmChannelId])
  const kList = await invitable(K)
  check('…everyone in the server who can join, for someone who blocked nobody', [true, true, true], [kList.includes(L.id), kList.includes(M.id), kList.includes(invitees[0].id)])
  const q4 = await invite(Q4, R4, raidroom, lounge)
  check('held by a lockdown, into a conversation they already have: as a message there', 201, q4.status)

  // A block after the invitation was sent, then unblocking
  const toL = await invite(K, L)
  await sleep(300)
  check('an invitation sent before any block', [201, true], [toL.status, (await toasts(L)).some((t) => t.messageId === toL.json.messageId)])
  await block(L, K)
  check('…its toast isn\'t shown again once they block the inviter', false, (await toasts(L)).some((t) => t.messageId === toL.json.messageId))
  const resend = await invite(K, L)
  check('…nor sent again', [403, 'BLOCKED'], [resend.status, resend.json?.code])
  await http(K.cookie, 'PUT', `/api/friends/blocks/${L.id}`)
  check('a block by the inviter hides it the same way', false, (await toasts(L)).some((t) => t.messageId === toL.json.messageId))
  await http(K.cookie, 'DELETE', `/api/friends/blocks/${L.id}`)
  await http(L.cookie, 'DELETE', `/api/friends/blocks/${K.id}`)
  check('unblocked both ways: the open invitation is back, and inviting again finds it', [true, 200, toL.json.messageId],
    [(await toasts(L)).some((t) => t.messageId === toL.json.messageId), (await invite(K, L)).status, (await invite(K, L)).json.messageId])
  await query(`update servers set locked_down_at = null where id = $1`, [raidroom])
  check('the lockdown lifts: inviting a fellow member goes', 201, (await invite(inviters[7], invitees[7], raidroom, lounge)).status)

  // ------------------------------------------------------------ held by a ban-evasion hold: the way a held member is in a call
  const Hd = await make('held', 'Hal Held'), Z = await make('banned', 'Zed Banned'), M2 = await make('m2', 'Mo Two'), Fr = await make('fr', 'Fay Friend')
  await joinByInvite(O, workshop, Hd, Z, M2, Fr)
  await http(Hd.cookie, 'POST', '/api/friends/requests', { userId: Fr.id })
  await http(Fr.cookie, 'POST', `/api/friends/requests/${Hd.id}/accept`)
  check('a member is banned', true, [200, 201, 204].includes((await http(O.cookie, 'PUT', `/api/servers/${workshop}/bans/${Z.id}`, {})).status))
  await query(`insert into ban_matches (server_id, user_id, banned_user_id, strength) values ($1, $2, $3, 'strong')`, [workshop, Hd.id, Z.id])
  check('held for ban evasion, they may still join the call', 200, (await http(Hd.cookie, 'POST', `/api/servers/${workshop}/channels/${hangout}/voice`)).status)
  sid[Hd.id] = (await lkJoined(hangout, Hd)).sid
  const heldInv = await invite(Hd, M2)
  check('held here, inviting a fellow member: refused, nothing made', [403, 'BLOCKED', 0], [heldInv.status, heldInv.json?.code, (await query(`select count(*)::int as n from channels where dm_key = $1`, [dmKey(Hd, M2)]))[0].n])
  check('…inviting a friend goes', 201, (await invite(Hd, Fr)).status)
  const hdList = await invitable(Hd)
  check('…and Invite lists the friend and not the fellow member', [true, false], [hdList.includes(Fr.id), hdList.includes(M2.id)])

  // ------------------------------------------------------------ a bot: only into a conversation someone started with it
  const B1 = await make('b1', 'Bea Botfriend'), B2 = await make('b2', 'Bo Stranger')
  await joinByInvite(O, workshop, B1, B2)
  const bot = await http(O.cookie, 'POST', '/api/bots', { name: 'Invite Bot' })
  botOwner = O; botId = bot.json?.bot?.id
  const token = bot.json?.token
  check('a bot is made and added to the server', [201, 201], [bot.status, (await http(O.cookie, 'POST', `/api/servers/${workshop}/bots`, { botId })).status])
  check('…and may join the call', 200, (await asBot(token, 'POST', `/api/servers/${workshop}/channels/${hangout}/voice`)).status)
  sid[botId] = (await lkJoined(hangout, { id: botId })).sid
  const botDm = await asBot(token, 'POST', '/api/dms', { userId: B2.id })
  const botInv = await asBot(token, 'POST', `/api/servers/${workshop}/channels/${hangout}/voice/invite`, { userId: B2.id })
  const botMade = [(await query(`select count(*)::int as n from channels where dm_key = $1`, [dmKey({ id: botId }, B2)]))[0].n, (await query(`select count(*)::int as n from voice_invites where inviter_id = $1`, [botId]))[0].n]
  console.log(`      a bot inviting a member it has no conversation with: ${botInv.status} ${botInv.json?.code ?? ''}; made (conversations, invitations) ${JSON.stringify(botMade)}; POST /api/dms ${botDm.status} ${botDm.json?.code ?? ''}`)
  check('a bot inviting a member it has no conversation with: refused as POST /api/dms refuses it, nothing made',
    [[403, 'BOT', 'A bot can answer people who message it, not message them first.'], [0, 0]], [[botInv.status, botInv.json?.code, botInv.json?.message], botMade])
  check('…POST /api/dms answers it the same', [403, 'BOT'], [botDm.status, botDm.json?.code])
  const theirDm = (await http(B1.cookie, 'POST', '/api/dms', { userId: botId })).json?.channelId
  const botInv1 = await asBot(token, 'POST', `/api/servers/${workshop}/channels/${hangout}/voice/invite`, { userId: B1.id })
  check('a bot invites into a conversation someone started with it', [201, theirDm], [botInv1.status, botInv1.json?.dmChannelId])

  // ------------------------------------------------------------ what a message's send asks: a confirmed email, About
  const U = await make('unverified', 'Uma Unverified'), Ab = await make('unaccepted', 'Abe Unaccepted'), M3 = await make('m3', 'Max Three')
  await joinByInvite(O, workshop, U, Ab, M3)
  sid[U.id] = (await lkJoined(hangout, U)).sid
  sid[Ab.id] = (await lkJoined(hangout, Ab)).sid
  const sentBy = async (who) => [(await query(`select count(*)::int as n from channels where dm_key = $1`, [dmKey(who, M3)]))[0].n, (await query(`select count(*)::int as n from voice_invites where inviter_id = $1`, [who.id]))[0].n]
  await query(`update instance_settings set email_enabled = true, email_verification = 'everywhere', smtp_host = '127.0.0.1', smtp_port = 9 where id = 1`)
  await query(`update "user" set email_verified = false where id = $1`, [U.id])
  const uInv = await invite(U, M3)
  const uMade = await sentBy(U)
  console.log(`      unconfirmed email at 'everywhere': ${uInv.status} ${uInv.json?.code ?? ''}; made (conversations, invitations) ${JSON.stringify(uMade)}`)
  check('an unconfirmed email at verification \'everywhere\': refused as a message is, nothing made',
    [[403, 'EMAIL_UNVERIFIED', 'Confirm your email to post here.'], [0, 0]], [[uInv.status, uInv.json?.code, uInv.json?.message], uMade])
  await query(`update instance_settings set email_enabled = $1, email_verification = $2, smtp_host = $3, smtp_port = $4 where id = 1`, [saved.email_enabled, saved.email_verification, saved.smtp_host, saved.smtp_port])
  check('…with verification back as it was, it goes', 201, (await invite(U, M3)).status)
  await query(`update instance_settings set about = 'Be kind (it-vinvblock).', about_version = $1 where id = 1`, [saved.about_version + 1])
  await query(`update "user" set about_accepted_version = $1 where id = $2`, [saved.about_version, Ab.id])
  const abInv = await invite(Ab, M3)
  const abMade = await sentBy(Ab)
  console.log(`      About not accepted: ${abInv.status} ${abInv.json?.code ?? ''}; made (conversations, invitations) ${JSON.stringify(abMade)}`)
  check('About changed and not yet accepted: refused as a message is, nothing made',
    [[403, 'ABOUT_NOT_ACCEPTED', 'Accept the instance’s rules to post.'], [0, 0]], [[abInv.status, abInv.json?.code, abInv.json?.message], abMade])
  await query(`update "user" set about_accepted_version = $1 where id = $2`, [saved.about_version + 1, Ab.id])
  check('…accepted, it goes', 201, (await invite(Ab, M3)).status)
  await query(`update instance_settings set about = $1, about_version = $2 where id = 1`, [saved.about, saved.about_version])

  for (const u of [...inviters.slice(0, 7), H, K, X1]) await lkLeft(hangout, u, sid[u.id], 'CLIENT_INITIATED')
  for (const u of [...inviters.slice(7), Q4]) await lkLeft(lounge, u, sid[u.id], 'CLIENT_INITIATED')
  for (const u of [Hd, { id: botId }, U, Ab]) await lkLeft(hangout, u, sid[u.id], 'CLIENT_INITIATED')
  await lkLeft(group, G1, sid[G1.id], 'CLIENT_INITIATED')
} finally {
  await query(`update instance_settings set email_enabled = $1, email_verification = $2, smtp_host = $3, smtp_port = $4, about = $5, about_version = $6 where id = 1`,
    [saved.email_enabled, saved.email_verification, saved.smtp_host, saved.smtp_port, saved.about, saved.about_version])
  for (const s of sockets) s.disconnect()
  if (botId) await http(botOwner.cookie, 'DELETE', `/api/bots/${botId}`)
  // The servers its owners made go first, so deleting the owners leaves nothing behind
  for (const u of users) {
    for (const sv of (await http(u.cookie, 'GET', '/api/servers')).json?.servers ?? []) if (sv.ownerId === u.id) await http(u.cookie, 'DELETE', `/api/servers/${sv.id}`)
  }
  for (const u of users) await deleteAccount(u)
}
await finish()
