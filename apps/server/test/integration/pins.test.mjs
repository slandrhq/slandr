// Pinned messages (3.1): Pin messages (on for Moderator and Ministrator, and
// for a channel's moderators there) pins a top-level message; everyone in
// the channel hears it live; a pin can turn its thread's replies off;
// unpinning or deleting the message clears it.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, connect, emit, sleep, seededRole } from './helpers.mjs'

const P = 'it-pins'
await cleanupLeftovers(P)

const O = await signUp(P, 'owner', 'Otto Owner'), M = await signUp(P, 'mod', 'Mo Moderator'), U = await signUp(P, 'user', 'Una User'),
  N = await signUp(P, 'chanmod', 'Nadia Chanmod'), X = await signUp(P, 'outsider', 'Xen Outsider')
const users = [O, M, U, N, X]
const sockets = []
const PIN = 1 << 18

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Pin Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${serverId}/channels`
  await joinByInvite(O, serverId, M, U, N)
  const roles = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  check('new servers: Moderator and Ministrator can pin, @everyone cannot', [true, true, false],
    ['proctor', 'provost'].map((kind) => (seededRole(roles, kind).permissions & PIN) !== 0).concat((roles.find((r) => r.isEveryone).permissions & PIN) !== 0))
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${seededRole(roles, 'proctor').id}/members/${M.id}`)
  const other = (await http(O.cookie, 'POST', base, { name: 'other' })).json.channel
  await http(O.cookie, 'PUT', `${base}/${other.id}/moderators/${N.id}`)

  const [uS, oS] = [await connect(U), await connect(O)]
  sockets.push(uS, oS)
  for (const s of sockets) await emit(s, 'channel:join', { channelId: general })
  const pinEvents = []
  uS.on('message:pinned', (p) => pinEvents.push(p))
  const send = (s, content, extra = {}, channelId = general) => emit(s, 'message:send', { channelId, content, nonce: crypto.randomUUID(), ...extra })
  const pin = (who, id, body = {}, channelId = general) => http(who.cookie, 'PUT', `${base}/${channelId}/messages/${id}/pin`, body)
  const pins = async (who, channelId = general) => (await http(who.cookie, 'GET', `${base}/${channelId}/pins`)).json?.pins

  const rules = await send(uS, 'House rules: be kind, keep #chat on topic.')
  const other1 = await send(oS, 'Other channel note', {}, other.id)

  // ------------------------------------------------------------ who
  // bit: server PIN_MESSAGES refused
  check('members without Pin messages cannot pin', 403, (await pin(U, rules.messageId)).status)
  const pinned = await pin(M, rules.messageId)
  // bit: server PIN_MESSAGES granted
  check('a Moderator pins', [200, 'Mo Moderator', false], [pinned.status, pinned.json?.pin?.pinnedBy?.name, pinned.json?.pin?.repliesLocked])
  await sleep(300)
  check('the channel hears it live', [rules.messageId, true], [pinEvents[0]?.id, !!pinEvents[0]?.pinnedAt])
  check("a channel's moderator pins there", 200, (await pin(N, other1.messageId, {}, other.id)).status)
  check('but not elsewhere', 403, (await pin(N, rules.messageId)).status)
  check('outsiders get nothing', [404, undefined], [(await pin(X, rules.messageId)).status, await pins(X)])

  // ------------------------------------------------------------ replies
  const firstPinnedAt = pinned.json.pin.pinnedAt
  const locked = await pin(O, rules.messageId, { allowReplies: false })
  check('turn replies off: the pin keeps its time and who pinned it', [true, firstPinnedAt, 'Mo Moderator'],
    [locked.json?.pin?.repliesLocked, locked.json?.pin?.pinnedAt, locked.json?.pin?.pinnedBy?.name])
  const refused = await send(uS, 'But what about…', { parentId: rules.messageId })
  check('nobody can reply while it is off', [false, 'Replies are turned off for this message.'], [refused.success, refused.error])
  const list = await pins(U)
  check('the pins list', [1, rules.messageId, true, 'Una User'], [list?.length, list?.[0]?.id, list?.[0]?.repliesLocked, list?.[0]?.author?.name])
  const hist = (await http(U.cookie, 'GET', `${base}/${general}/messages`)).json.messages.find((m) => m.id === rules.messageId)
  check('history shows it pinned, replies off', [true, true], [!!hist?.pinnedAt, hist?.repliesLocked])

  // ------------------------------------------------------------ unpinning
  check('unpin', 204, (await http(O.cookie, 'DELETE', `${base}/${general}/messages/${rules.messageId}/pin`)).status)
  check('unpinning turns replies back on', true, (await send(uS, 'Thanks!', { parentId: rules.messageId })).success)
  check('unpinning twice', 404, (await http(O.cookie, 'DELETE', `${base}/${general}/messages/${rules.messageId}/pin`)).status)
  const reply = (await query(`select id from messages where parent_id = $1`, [rules.messageId]))[0]
  check('a reply cannot be pinned', 404, (await pin(O, reply.id)).status)

  // ------------------------------------------------------------ deleting
  const doomed = await send(uS, 'Pinned, then deleted')
  await pin(M, doomed.messageId)
  await http(U.cookie, 'DELETE', `${base}/${general}/messages/${doomed.messageId}`)
  check('deleting a pinned message unpins it', [0], [(await pins(U)).length])
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) {
    for (const s of await query(`select id from servers where owner_id = $1`, [u.id])) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
}
await finish()
