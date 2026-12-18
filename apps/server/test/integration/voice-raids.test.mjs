// The new-member wait reaching voice and voice in a raid's answer (0.9.18, part seven): someone in a server's wait
// joins to listen, with no microphone, camera or screen in their token, and the moderators in the call are told who
// waits; when it ends their microphone is allowed in the call and they're told (they stay muted); the email wait the
// same. A raid alert's Mute everyone who joined in the last hour (one audit entry, later arrivals caught while the alert
// is up, Unmute them), lockdown refusing those members' voice joins and holding their messages, and Home's Waiting for
// moderators counting the alert. Needs LiveKit and LIVEKIT_* set (its webhooks are scripted with lkWebhook).
import { check, cleanupLeftovers, connect, deleteAccount, emit, envVar, finish, http, joinByInvite, lkJoined, lkLeft, query, signUp, sleep, seededRole } from './helpers.mjs'

const P = 'it-vraid'
if (!(await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled || !envVar('LIVEKIT_API_KEY')) {
  console.log('SKIP  voice is off (set LIVEKIT_API_KEY and LIVEKIT_API_SECRET, and run LiveKit)')
  await finish()
}
await cleanupLeftovers(P)

const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url'))
const sources = (res) => (claims(res.json.token).video.canPublishSources ?? []).map((x) => String(x).toLowerCase())

const O = await signUp(P, 'owner', 'Theo Owner')
const Mo = await signUp(P, 'mod', 'Priya Mod', { host: false })
const [W, G, H, F] = await Promise.all(['w', 'g', 'h', 'f'].map((t, i) => signUp(P, t, ['Wes', 'Gus', 'Hana', 'Fen'][i], { host: false })))
const users = [O, Mo, W, G, H, F]
const sockets = []

try {
  const serverId = (await http(O.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json.server.id
  const base = `/api/servers/${serverId}/channels`
  await joinByInvite(O, serverId, Mo)
  const roles = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${seededRole(roles, 'proctor').id}/members/${Mo.id}`)
  // The moderator has been a member for a while
  await query(`update server_members set joined_at = now() - interval '3 hours' where server_id = $1 and user_id in ($2, $3)`, [serverId, O.id, Mo.id])
  const shop = (await http(O.cookie, 'POST', base, { name: 'shop-call', type: 'voice' })).json.channel
  const general = (await http(O.cookie, 'GET', base)).json.channels.find((c) => c.type === 'text')
  const token = (u, id = shop.id) => http(u.cookie, 'POST', `${base}/${id}/voice`, {})
  const socketOf = {}
  for (const u of [O, Mo, W, G, H, F]) { socketOf[u.id] = await connect(u); sockets.push(socketOf[u.id]) }
  const heard = (u, event) => { const got = []; socketOf[u.id].on(event, (e) => got.push(e)); return got }
  const sid = {}
  const join = async (u, id = shop.id) => { sid[u.id] = (await lkJoined(id, u)).sid }

  // ------------------------------------------------------------ the new-member wait
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { newMemberWaitMinutes: 10 })
  await joinByInvite(O, serverId, W)
  const wTok = await token(W)
  check('in the wait, you join to listen: no microphone, camera or screen, and when it ends', [200, false, false, [], true, false],
    [wTok.status, wTok.json.canSpeak, wTok.json.canVideo, sources(wTok), Math.abs(new Date(wTok.json.wait?.until ?? 0).getTime() - Date.now() - 600_000) < 60_000, wTok.json.wait?.email])
  const modWaits = heard(Mo, 'voice:waits'), wOver = heard(W, 'voice:wait_over')
  await join(Mo)
  await join(W)
  await sleep(400)
  check('a moderator in the call is told who waits, and until when', [true], [modWaits.some((e) => e.channelId === shop.id && W.id in e.waiting)])
  const asMember = (await http(W.cookie, 'GET', `/api/servers/${serverId}/voice`)).json
  check('nobody else is (a member loading the calls isn\'t told)', [true, undefined], [!!asMember.channels?.[shop.id], asMember.waiting])
  const asMod = (await http(Mo.cookie, 'GET', `/api/servers/${serverId}/voice`)).json
  check('…and the server\'s calls say it to a moderator who loads them', true, !!asMod.waiting?.[shop.id]?.[W.id])
  check('a camera waits too', [403, true], await http(W.cookie, 'POST', `${base}/${shop.id}/voice/camera`).then((r) => [r.status, /wait/.test(r.json.message)]))
  await emit(socketOf[W.id], 'voice:state', { muted: false, deafened: false }); await sleep(300)
  check('unmuting in the wait takes no place', [], (await http(Mo.cookie, 'GET', `${base}/${shop.id}/voice/talk`)).json.talk.talking)
  // The wait ends in two seconds: leave and come back so the call times it from now
  await lkLeft(shop.id, W, sid[W.id], 'CLIENT_INITIATED')
  await query(`update server_members set joined_at = now() - interval '10 minutes' + interval '2 seconds' where server_id = $1 and user_id = $2`, [serverId, W.id])
  await join(W)
  await sleep(3500)
  check('the wait ends in the call: they\'re told, and the moderators\' list loses them', [1, shop.id, false],
    [wOver.length, wOver[0]?.channelId, !!(await http(Mo.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.waiting?.[shop.id]?.[W.id]])
  const after = await token(W)
  check('…and their microphone is theirs (a new token carries it)', [true, true, undefined], [after.json.canSpeak, sources(after).includes('microphone'), after.json.wait])
  // The wait changed while they're in the call: raised, it holds them again; removed, it ends at once
  const modWaits2 = heard(Mo, 'voice:waits')
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { newMemberWaitMinutes: 60 })
  await sleep(500)
  check('the wait raised with them in the call: they listen again, and the moderators hear', [true, false],
    [modWaits2.some((e) => e.channelId === shop.id && W.id in e.waiting), (await token(W)).json.canSpeak])
  const overBefore = wOver.length
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { newMemberWaitMinutes: 0 })
  await sleep(500)
  check('…removed: it ends in the call at once, and they\'re told', [overBefore + 1, true], [wOver.length, (await token(W)).json.canSpeak])
  await lkLeft(shop.id, W, sid[W.id], 'CLIENT_INITIATED')

  // The email wait: only while the instance sends email
  const [mail] = await query(`select email_enabled from instance_settings where id = 1`)
  if (mail.email_enabled) {
    await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { newMemberNeedsEmail: true })
    await query(`update "user" set email_verified = false where id = $1`, [W.id])
    const e = await token(W)
    check('a server that asks for a confirmed email: listening until it is', [false, null, true], [e.json.canSpeak, e.json.wait?.until, e.json.wait?.email])
    check('…and the way in says so first', true, (await http(W.cookie, 'GET', `/api/servers/${serverId}/me/limits`)).json.newMemberEmail)
    await query(`update "user" set email_verified = true where id = $1`, [W.id])
    await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { newMemberNeedsEmail: false })
  } else {
    console.log('(email is off on this instance: the email wait is not checked)')
  }

  // ------------------------------------------------------------ a raid alert
  await joinByInvite(O, serverId, G, H)
  await query(`update servers set raid_at = now(), raid_count = 23 where id = $1`, [serverId])
  const people = (await http(Mo.cookie, 'GET', `/api/servers/${serverId}/safety/raid/voice`)).json.people
  check('nobody of the last hour in voice yet', [], people)
  await join(G); await join(H)
  await emit(socketOf[G.id], 'voice:state', { muted: false, deafened: false })
  await sleep(1500)
  const listed = (await http(Mo.cookie, 'GET', `/api/servers/${serverId}/safety/raid/voice`)).json.people
  check('the dialog names who joined in the last hour and is in voice, and how', [[G.id, H.id].sort(), 'talking', 'listening', 'shop-call'],
    [listed.map((p) => p.id).sort(), listed.find((p) => p.id === G.id)?.state, listed.find((p) => p.id === H.id)?.state, listed[0]?.channelName])
  check('only someone who can mute members asks', 403, (await http(G.cookie, 'GET', `/api/servers/${serverId}/safety/raid/voice`)).status)
  const alert = (await http(Mo.cookie, 'GET', `/api/servers/${serverId}/safety`)).json.raidAlert
  check('the alert counts who of the last hour is in voice', [2, null], [alert?.inVoice, alert?.voiceMute])
  const refusedMute = await http(G.cookie, 'POST', `/api/servers/${serverId}/safety/raid/voice`)
  check('only someone who can mute members mutes them, and the refusal says what it takes', [403, 'Muting people takes Mute others.'], [refusedMute.status, refusedMute.json?.message])
  const gModerated = heard(G, 'voice:moderated')
  const muted = await http(Mo.cookie, 'POST', `/api/servers/${serverId}/safety/raid/voice`)
  await sleep(400)
  const state = (await http(Mo.cookie, 'GET', `/api/servers/${serverId}/voice`)).json
  const p = (id) => state.channels[shop.id].find((x) => x.userId === id)
  check('Mute everyone who joined in the last hour: a moderator\'s mute, the moderator\'s own left alone', [200, [G.id, H.id].sort(), true, true, false, false],
    [muted.status, muted.json.muted?.sort(), p(G.id)?.serverMuted, p(H.id)?.serverMuted, p(Mo.id)?.serverMuted ?? false, p(W.id)?.serverMuted ?? false])
  check('…told to them as a moderator\'s mute', ['mute', 'Priya Mod'], [gModerated[0]?.action, gModerated[0]?.by?.name])
  check('…which frees the place they talked in', false, (await http(Mo.cookie, 'GET', `${base}/${shop.id}/voice/talk`)).json.talk.talking.includes(G.id))
  const entries = await query(`select details from audit_log where server_id = $1 and action = 'voice.raid-mute'`, [serverId])
  check('one entry in the audit log, naming them', [1, 2, ['Gus', 'Hana']], [entries.length, entries[0]?.details.count, [...(entries[0]?.details.names ?? [])].sort()])
  check('the alert says who did it', ['Priya Mod', 2], await http(Mo.cookie, 'GET', `/api/servers/${serverId}/safety`).then((r) => [r.json.raidAlert?.voiceMute?.by, r.json.raidAlert?.voiceMute?.count]))
  await joinByInvite(O, serverId, F)
  await join(F); await sleep(500)
  check('while the alert is up, someone else of that hour coming into voice is muted as they join', true,
    (await http(Mo.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.channels[shop.id].find((x) => x.userId === F.id)?.serverMuted)
  const held = (await http(Mo.cookie, 'GET', '/api/users/me/held')).json.servers.find((s) => s.serverId === serverId)
  check('Home\'s Waiting for moderators counts the alert as one thing, with the mute', { muted: 3 }, held?.raid)
  const undone = await http(Mo.cookie, 'DELETE', `/api/servers/${serverId}/safety/raid/voice`)
  await sleep(400)
  const back = (await http(Mo.cookie, 'GET', `/api/servers/${serverId}/voice`)).json.channels[shop.id]
  check('Unmute them: undone the same way, for all three', [200, 3, false, false, false],
    [undone.status, undone.json.unmuted?.length, back.find((x) => x.userId === G.id)?.serverMuted, back.find((x) => x.userId === H.id)?.serverMuted, back.find((x) => x.userId === F.id)?.serverMuted])

  // ------------------------------------------------------------ lockdown
  await lkLeft(shop.id, G, sid[G.id], 'CLIENT_INITIATED')
  await http(Mo.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { lockdown: true })
  const refused = await token(G)
  check('locked down: someone who joined during the alert can\'t join voice', [403, 'locked'], [refused.status, refused.json.reason])
  const post = await emit(socketOf[G.id], 'message:send', { channelId: general.id, content: 'hello', nonce: crypto.randomUUID() })
  check('…and their messages are held, as the wait holds them', [false, 'LOCKDOWN'], [post.success, post.code])
  check('a member from before the alert isn\'t held', 200, (await token(Mo)).status)
  await http(Mo.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { lockdown: false })
  check('the lockdown lifts: voice opens to them, and the alert is gone from Home', [200, undefined],
    [(await token(G)).status, (await http(Mo.cookie, 'GET', '/api/users/me/held')).json.servers.find((s) => s.serverId === serverId)?.raid])
  await query(`update servers set raid_at = now(), raid_count = 23 where id = $1`, [serverId])
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { raidAlert: false })
  check('no alert, no mute to press', 409, (await http(Mo.cookie, 'POST', `/api/servers/${serverId}/safety/raid/voice`)).status)
  for (const u of [Mo, H, F]) if (sid[u.id]) await lkLeft(shop.id, u, sid[u.id], 'CLIENT_INITIATED')
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
}
await finish()
