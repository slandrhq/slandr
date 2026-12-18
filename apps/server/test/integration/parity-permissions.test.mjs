// 0.9.11, Discord parity: the permissions that stand on their own. Time out
// members (it was Kick members'), Add reactions (it was Send messages'),
// Send messages in threads, and what a channel says you may do in it.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep, seededRole } from './helpers.mjs'

const P = 'it-parity'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Parity Owner'), H = await signUp(P, 'helper', 'Parity Helper'), K = await signUp(P, 'kicker', 'Parity Kicker')
const A = await signUp(P, 'a', 'Parity Alice'), R = await signUp(P, 'rafe', 'Parity Rafe')
const sockets = []
const B = { VIEW: 1n, SEND: 2n, HISTORY: 4n, MANAGE_MESSAGES: 8n, KICK: 1n << 13n, TIMEOUT: 1n << 26n, REACT: 1n << 27n, THREADS: 1n << 28n, MANAGE_THREADS: 1n << 29n, MANAGE_STAGE: 1n << 30n, MANAGE_EVENTS: 1n << 33n }
const bits = (n) => n.toString()
const has = (set, bit) => (BigInt(set) & bit) !== 0n
let serverId

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Parity Server' })).json
  serverId = created.server.id
  const general = created.defaultChannelId, base = `/api/servers/${serverId}`
  await joinByInvite(O, serverId, H, K, A, R)
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const everyone = roles.find((r) => r.position === 0), moderator = seededRole(roles, 'proctor'), ministrator = seededRole(roles, 'provost')
  check('a new server: everyone reacts, replies in threads, raises a hand and plays sounds', [true, true, true, true],
    [has(everyone.permissions, B.REACT), has(everyone.permissions, B.THREADS), has(everyone.permissions, 1n << 31n), has(everyone.permissions, 1n << 34n)])
  check('…Moderators time out, manage threads and run stages; Ministrators make and manage events too', [true, true, true, false, true, true],
    [has(moderator.permissions, B.TIMEOUT), has(moderator.permissions, B.MANAGE_THREADS), has(moderator.permissions, B.MANAGE_STAGE), has(moderator.permissions, B.MANAGE_EVENTS), has(ministrator.permissions, 1n << 32n), has(ministrator.permissions, B.MANAGE_EVENTS)])

  // ------------------------------------------------------------ Time out members, on its own
  const helper = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Helper', permissions: bits(B.TIMEOUT) })).json.role
  const kicker = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Kicker', permissions: bits(B.KICK) })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${helper.id}/members/${H.id}`)
  await http(O.cookie, 'PUT', `${base}/roles/${kicker.id}/members/${K.id}`)
  const timeout = (who, target, minutes = 10) => http(who.cookie, 'POST', `${base}/members/${target.id}/timeout`, { minutes, reason: 'Posting the same ad twice.' })
  check('a member can’t time anyone out', 403, (await timeout(A, R)).status)
  // bit: server TIMEOUT_MEMBERS granted
  check('a Helper, with Time out members alone, can', [200, true], (({ status, json }) => [status, !!json?.timedOutUntil])(await timeout(H, R)))
  check('…and can’t kick', 403, (await http(H.cookie, 'DELETE', `${base}/members/${R.id}`)).status)
  check('…and lifts it', 204, (await http(H.cookie, 'DELETE', `${base}/members/${R.id}/timeout`)).status)
  // bit: server TIMEOUT_MEMBERS refused
  check('Kick members no longer times out', 403, (await timeout(K, R)).status)
  check('the rank rule holds: nobody times out the Master', 403, (await timeout(H, O)).status)
  check('the audit log has it', ['member.timeout', 'member.timeout-lifted'], (await query(`select action from audit_log where server_id = $1 and action like 'member.timeout%' order by created_at`, [serverId])).map((r) => r.action))

  // ------------------------------------------------------------ a role people pick can't hold what's over other people
  const picked = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Regular', permissions: bits(B.VIEW | B.SEND | B.REACT | B.THREADS) })).json.role
  check('a role people pick, with what everyone may hold', true, (await http(O.cookie, 'PATCH', `${base}/roles/${picked.id}`, { pickable: true })).json?.role?.pickable)
  for (const [name, bit] of [['Time out members', B.TIMEOUT], ['Manage threads', B.MANAGE_THREADS], ['Manage stage', B.MANAGE_STAGE], ['Manage events', B.MANAGE_EVENTS]]) {
    await http(O.cookie, 'PATCH', `${base}/roles/${picked.id}`, { permissions: bits(B.VIEW | B.SEND | bit) })
    const [row] = await query(`select pickable from roles where id = $1`, [picked.id])
    const again = await http(O.cookie, 'PATCH', `${base}/roles/${picked.id}`, { pickable: true })
    check(`…given ${name}, it stops being picked, and can’t be marked again while it holds it`, [false, true], [row.pickable, again.status >= 400])
    await http(O.cookie, 'PATCH', `${base}/roles/${picked.id}`, { permissions: bits(B.VIEW | B.SEND | B.REACT | B.THREADS) })
    await http(O.cookie, 'PATCH', `${base}/roles/${picked.id}`, { pickable: true })
  }

  // ------------------------------------------------------------ a read-only channel that takes reactions and threads
  const ann = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'announcements', type: 'text' })).json.channel.id
  const put = (ch, allow, deny) => http(O.cookie, 'PUT', `${base}/channels/${ch}/permissions/role/${everyone.id}`, { allow: bits(allow), deny: bits(deny) })
  check('the channel denies Send messages to everyone, and says reactions and threads are allowed', 200, (await put(ann, B.REACT | B.THREADS, B.SEND)).status)
  const os = await connect(O); sockets.push(os)
  const as = await connect(A); sockets.push(as)
  await emit(os, 'channel:join', { channelId: ann }); await emit(as, 'channel:join', { channelId: ann })
  const send = (s, channelId, content, parentId) => emit(s, 'message:send', { channelId, content, nonce: crypto.randomUUID(), ...(parentId && { parentId }) })
  const post = await send(os, ann, 'The dust collector is being serviced Thursday.')
  const msgId = post?.message?.id ?? (await query(`select id from messages where channel_id = $1 and parent_id is null order by created_at desc limit 1`, [ann]))[0].id
  // bit: server SEND_MESSAGES refused
  check('a member can’t post in it', false, (await send(as, ann, 'me too')).success)
  const reply = await send(as, ann, 'Does that include the bandsaw?', msgId)
  // bit: server SEND_IN_THREADS granted
  check('…and can reply in a thread under a message', true, reply.success)
  const react = (who, id, e) => http(who.cookie, 'PUT', `/api/messages/${id}/reactions/${encodeURIComponent(e)}`)
  // bit: server ADD_REACTIONS granted
  check('…and react', 204, (await react(A, msgId, '👍')).status)
  const chans = async (who) => (await http(who.cookie, 'GET', `${base}/channels`)).json.channels
  const mine = async (who, id) => BigInt((await chans(who)).find((c) => c.id === id).permissions)
  check('the channel list says what a member may do there', [false, true, true, true], await mine(A, ann).then((p) => [(p & B.SEND) !== 0n, (p & B.REACT) !== 0n, (p & B.THREADS) !== 0n, (p & B.VIEW) !== 0n]))
  check('…and in a channel with nothing of its own, what their roles give', [true, true, true], await mine(A, general).then((p) => [(p & B.SEND) !== 0n, (p & B.REACT) !== 0n, (p & B.THREADS) !== 0n]))
  check('…the Master holds everything everywhere', true, await mine(O, ann).then((p) => (p & B.SEND) !== 0n && (p & B.MANAGE_THREADS) !== 0n))

  // Add reactions denied: only what's already on the message
  await put(ann, B.THREADS, B.SEND | B.REACT)
  // bit: server ADD_REACTIONS refused
  check('without Add reactions, a new emoji is refused', [403, 'NO_ADD_REACTIONS'], (({ status, json }) => [status, json?.code])(await react(H, msgId, '🎉')))
  check('…adding to one that’s already there is not', 204, (await react(H, msgId, '👍')).status)
  check('…and taking yours away is always yours', 204, (await http(H.cookie, 'DELETE', `/api/messages/${msgId}/reactions/${encodeURIComponent('👍')}`)).status)
  check('the list says so', [false, true], await mine(H, ann).then((p) => [(p & B.REACT) !== 0n, (p & B.THREADS) !== 0n]))

  // Send messages in threads denied: reading only
  await put(ann, 0n, B.SEND | B.REACT | B.THREADS)
  const refused = await send(as, ann, 'one more thing', msgId)
  // bit: server SEND_IN_THREADS refused
  check('without Send messages in threads, a thread reply is refused', [false, true], [refused.success, /threads/.test(refused.error ?? '')])
  check('the Master still replies', true, (await send(os, ann, 'It does.', msgId)).success)

  // The other way round: posting allowed, threads not
  await put(general, 0n, B.THREADS)
  const top = await send(as, general, 'a message in general')
  // bit: server SEND_MESSAGES granted
  check('where only threads are denied, posting works', true, top.success)
  const topId = top.message?.id ?? (await query(`select id from messages where channel_id = $1 and parent_id is null order by created_at desc limit 1`, [general]))[0].id
  check('…and replying in a thread doesn’t', false, (await send(as, general, 'a reply', topId)).success)

  // A direct message: reactions as before, no permission to hold
  const dm = (await http(A.cookie, 'POST', '/api/dms', { userId: H.id })).json
  const dmId = dm?.channelId ?? dm?.conversation?.channelId
  if (dmId) {
    await emit(as, 'channel:join', { channelId: dmId })
    const said = await send(as, dmId, 'hello')
    const saidId = said.message?.id ?? (await query(`select id from messages where channel_id = $1 order by created_at desc limit 1`, [dmId]))[0].id
    check('reacting in a direct message works as before', 204, (await react(H, saidId, '👍')).status)
  } else check('a direct message was opened', true, false)
  await sleep(50)
} finally {
  for (const s of sockets) s.disconnect()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of [O, H, K, A, R]) await deleteAccount(u)
  await finish()
}
