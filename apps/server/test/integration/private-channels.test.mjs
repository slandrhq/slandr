// Private channels and channel moderators (4.1): only the Master, people
// who can manage channels, moderators and the listed roles and people see a
// private channel, everywhere it shows (list, history, sockets, activity,
// notifications). Moderators delete messages in their channel only. Access
// changes apply at once, are cleaned up on leave and role delete, and are
// audited.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, connect, emit, sleep, seededRole } from './helpers.mjs'

const P = 'it-private'
await cleanupLeftovers(P)

const O = await signUp(P, 'owner', 'Theo Owner'), Mi = await signUp(P, 'min', 'Jonas Min'), R = await signUp(P, 'artist', 'Mara Artist'),
  U = await signUp(P, 'user', 'Ines User'), N = await signUp(P, 'mod', 'Nadia Mod'), X = await signUp(P, 'outsider', 'Oskar Out')
const users = [O, Mi, R, U, N, X]
const sockets = []

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${serverId}/channels`
  await joinByInvite(O, serverId, Mi, R, U, N)
  const roles = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${seededRole(roles, 'provost').id}/members/${Mi.id}`)
  const artists = (await http(O.cookie, 'POST', `/api/servers/${serverId}/roles`, { name: 'Artists' })).json.role
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${artists.id}/members/${R.id}`)
  const log = (await http(O.cookie, 'POST', base, { name: 'build-log' })).json.channel
  const sees = async (who) => (await http(who.cookie, 'GET', base)).json.channels?.some((c) => c.id === log.id) ?? false
  const post = (s, channelId, content) => emit(s, 'message:send', { channelId, content, nonce: crypto.randomUUID() })

  const uSocket = await connect(U), rSocket = await connect(R), oSocket = await connect(O), nSocket = await connect(N)
  sockets.push(uSocket, rSocket, oSocket, nSocket)
  const seen = { uActivity: [], rActivity: [], uChanged: 0, uNotified: [] }
  uSocket.on('channel:activity', (a) => seen.uActivity.push(a.channelId))
  rSocket.on('channel:activity', (a) => seen.rActivity.push(a.channelId))
  uSocket.on('channels:changed', () => seen.uChanged++)
  uSocket.on('notification', (n) => seen.uNotified.push(n.channelId))
  check('public: everyone sees it and can follow it', [true, true], [await sees(U), (await emit(uSocket, 'channel:join', { channelId: log.id })).success])

  // ------------------------------------------------------------ making it private
  // bit: server MANAGE_CHANNELS refused
  check('members cannot make it private', 403, (await http(U.cookie, 'PATCH', `${base}/${log.id}`, { isPrivate: true })).status)
  // bit: server MANAGE_CHANNELS granted
  check('make it private', 200, (await http(Mi.cookie, 'PATCH', `${base}/${log.id}`, { isPrivate: true })).status)
  await sleep(300)
  check('everyone is told to refetch their list', true, seen.uChanged >= 1)
  check('a plain member no longer sees it', [false, 404], [await sees(U), (await http(U.cookie, 'GET', `${base}/${log.id}/messages`)).status])
  check('…nor its name and topic by its id', 404, (await http(U.cookie, 'GET', `${base}/${log.id}`)).status)
  check('those who can see it still get it', [200, 'build-log'], await http(Mi.cookie, 'GET', `${base}/${log.id}`).then((r) => [r.status, r.json.channel?.name]))
  check('the Master and channel managers still do', [true, true], [await sees(O), await sees(Mi)])
  const before = uSocket.received.messages.length
  await emit(oSocket, 'channel:join', { channelId: log.id })
  await post(oSocket, log.id, 'secret plans')
  await sleep(300)
  check('an open tab that had joined stops getting it', before, uSocket.received.messages.length)
  check('nor can post or rejoin', [false, false], [(await post(uSocket, log.id, 'hi')).success, (await emit(uSocket, 'channel:join', { channelId: log.id })).success])
  check('no activity reaches them', false, seen.uActivity.includes(log.id))
  await post(oSocket, log.id, `hey <@${U.id}> look`)
  await sleep(400)
  check('mentioning them there notifies nobody who cannot see it', false, seen.uNotified.includes(log.id))

  // ------------------------------------------------------------ letting in
  const access = (who, body) => http(who.cookie, 'PUT', `${base}/${log.id}/access`, body)
  check('members cannot change who sees it', 403, (await access(U, { kind: 'user', subjectId: U.id })).status)
  check('let a role in', 204, (await access(Mi, { kind: 'role', subjectId: artists.id })).status)
  check('its holders see it', [true, false], [await sees(R), await sees(U)])
  await emit(rSocket, 'channel:join', { channelId: log.id })
  await post(oSocket, log.id, 'for the artists')
  await sleep(300)
  check('and get its activity', true, seen.rActivity.includes(log.id))
  check('let a person in', 204, (await access(Mi, { kind: 'user', subjectId: U.id })).status)
  check('they see it', true, await sees(U))
  check('only members can be let in', 404, (await access(Mi, { kind: 'user', subjectId: X.id })).status)
  check('not @everyone', 404, (await access(Mi, { kind: 'role', subjectId: roles.find((r) => r.isEveryone).id })).status)
  const listing = (await http(Mi.cookie, 'GET', `${base}/${log.id}/access`)).json
  check('the settings list', [true, ['Artists', 'Ines User'], 'Theo Owner', true], [listing.isPrivate, listing.entries.map((e) => e.name).sort(), listing.always.master.name, listing.always.managerRoles.includes('Provost')])
  const viewers = (await http(U.cookie, 'GET', `${base}/${log.id}/viewers`)).json
  check('who can see it', [true, [Mi.id, O.id, R.id, U.id].sort()], [viewers.isPrivate, [...viewers.userIds].sort()])
  check('outsiders to it get nothing', 404, (await http(N.cookie, 'GET', `${base}/${log.id}/viewers`)).status)

  // ------------------------------------------------------------ channel moderators
  check('add a channel moderator', 204, (await http(Mi.cookie, 'PUT', `${base}/${log.id}/moderators/${N.id}`)).status)
  check('moderators see the private channel', true, await sees(N))
  check('and are marked in the list', true, (await http(N.cookie, 'GET', base)).json.channels.find((c) => c.id === log.id)?.moderator)
  await emit(uSocket, 'channel:join', { channelId: log.id })
  const uMsg = await post(uSocket, log.id, 'a rude one')
  check("they delete anyone's message there", 204, (await http(N.cookie, 'DELETE', `${base}/${log.id}/messages/${uMsg.messageId}`)).status)
  const gMsg = await post(uSocket, general, 'fine in general')
  check('but nowhere else', 403, (await http(N.cookie, 'DELETE', `${base}/${general}/messages/${gMsg.messageId}`)).status)
  check('remove the moderator', 204, (await http(Mi.cookie, 'DELETE', `${base}/${log.id}/moderators/${N.id}`)).status)
  check('they lose it again', false, await sees(N))

  // ------------------------------------------------------------ taking away, cleanup
  check('take a person out', 204, (await http(Mi.cookie, 'DELETE', `${base}/${log.id}/access/user/${U.id}`)).status)
  check('gone for them', false, await sees(U))
  await http(Mi.cookie, 'PUT', `${base}/${log.id}/access`, { kind: 'user', subjectId: U.id })
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/members/${U.id}`)
  check('leaving (or removal) clears their listing', 0, (await query(`select 1 from channel_overrides where channel_id = $1 and subject_id = $2`, [log.id, U.id])).length)
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/roles/${artists.id}`)
  check('deleting a role clears it', [0, false], [(await query(`select 1 from channel_overrides where channel_id = $1 and subject_id = $2`, [log.id, artists.id])).length, await sees(R)])
  check('public again: everyone', [200, true], [(await http(O.cookie, 'PATCH', `${base}/${log.id}`, { isPrivate: false })).status, await sees(R)])

  const audit = await query(`select action from audit_log where server_id = $1 and category = 'moderation' order by created_at`, [serverId])
  const actions = audit.map((a) => a.action)
  check('access changes are logged', true, ['channel.private', 'channel.access-add', 'channel.access-remove', 'channel.moderator-add', 'channel.moderator-remove'].every((a) => actions.includes(a)))

  // The server's unread dot (Home, the switcher) counts a private channel for
  // everyone who sees it: here, those who see it through Manage channels, and the Master.
  await http(O.cookie, 'PATCH', `${base}/${log.id}`, { isPrivate: true })
  const serverUnread = async (who) => (await http(who.cookie, 'GET', '/api/servers')).json.servers.find((x) => x.id === serverId)?.unread
  for (const who of [O, Mi]) {
    for (const c of (await http(who.cookie, 'GET', base)).json.channels) await http(who.cookie, 'POST', `${base}/${c.id}/read`)
  }
  check('all read', [false, false], [await serverUnread(O), await serverUnread(Mi)])
  const miSocket = await connect(Mi)
  sockets.push(miSocket)
  await post(oSocket, log.id, 'For the channel managers')
  check('the server is unread for someone who manages channels', true, await serverUnread(Mi))
  await post(miSocket, log.id, 'Seen it')
  check('and for the Master', true, await serverUnread(O))

  // ------------------------------------------------------------ losing the role that let them in (0.10.0, S27)
  // An open tab that had joined a private channel's room leaves it the moment the role that opened the channel goes:
  // given by staff and taken, or picked in onboarding and dropped. Until then only View channel server-wide was asked,
  // so its messages, typing and threads kept coming.
  const vault = (await http(O.cookie, 'POST', base, { name: 'vault' })).json.channel
  await http(O.cookie, 'PATCH', `${base}/${vault.id}`, { isPrivate: true })
  const keepers = (await http(O.cookie, 'POST', `/api/servers/${serverId}/roles`, { name: 'Keepers' })).json.role
  const readers = (await http(O.cookie, 'POST', `/api/servers/${serverId}/roles`, { name: 'Readers' })).json.role
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/roles/${readers.id}`, { pickable: true })
  for (const r of [keepers, readers]) await http(O.cookie, 'PUT', `${base}/${vault.id}/access`, { kind: 'role', subjectId: r.id })
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${keepers.id}/members/${R.id}`)
  check('a member picks the role that opens it', 200, (await http(N.cookie, 'PUT', `/api/servers/${serverId}/onboarding/roles`, { roleIds: [readers.id] })).status)
  const heard = new Map()
  for (const [who, s] of [['R', rSocket], ['N', nSocket], ['Mi', miSocket]]) {
    const h = { messages: 0, typing: 0, activity: 0, threads: 0, threadActivity: 0 }
    heard.set(who, h)
    s.on('message:new', (m) => { if (m.channelId === vault.id) h.messages++ })
    s.on('typing:update', (t) => { if (t.channelId === vault.id) h.typing++ })
    s.on('channel:activity', (a) => { if (a.channelId === vault.id) h.activity++ })
    s.on('thread:updated', (t) => { if (t.channelId === vault.id) h.threads++ })
    s.on('thread:activity', (t) => { if (t.channelId === vault.id) h.threadActivity++ })
  }
  const joinedVault = []
  for (const s of [rSocket, nSocket, miSocket, oSocket]) joinedVault.push((await emit(s, 'channel:join', { channelId: vault.id })).success)
  check('those let in follow it', [true, true, true, true], joinedVault)
  const starter = await post(oSocket, vault.id, 'the vault’s first thread')
  const reply = (s, content) => emit(s, 'message:send', { channelId: vault.id, content, nonce: crypto.randomUUID(), parentId: starter.messageId })
  check('both reply in its thread, and so follow it', [true, true], [(await reply(rSocket, 'R was here')).success, (await reply(nSocket, 'N was here')).success])
  await sleep(300)
  check('while let in, they hear it', [true, true], [heard.get('R').messages > 0, heard.get('N').threads > 0])
  check('staff take the role away', 204, (await http(O.cookie, 'DELETE', `/api/servers/${serverId}/roles/${keepers.id}/members/${R.id}`)).status)
  check('the member drops the role they picked', 200, (await http(N.cookie, 'PUT', `/api/servers/${serverId}/onboarding/roles`, { roleIds: [] })).status)
  for (const h of heard.values()) for (const k of Object.keys(h)) h[k] = 0
  oSocket.emit('typing:start', { channelId: vault.id })
  await post(oSocket, vault.id, 'after the role went')
  await reply(oSocket, 'a reply after the role went')
  await sleep(500)
  const nothing = { messages: 0, typing: 0, activity: 0, threads: 0, threadActivity: 0 }
  check('their open tab hears nothing more of it: messages, typing, activity, its threads', nothing, heard.get('R'))
  check('…nor does the one who dropped the role they picked', nothing, heard.get('N'))
  check('someone who still sees it hears all of it', { messages: true, typing: true, activity: true, threads: true }, Object.fromEntries(['messages', 'typing', 'activity', 'threads'].map((k) => [k, heard.get('Mi')[k] > 0])))
  check('and they can’t follow it again', [false, false], [(await emit(rSocket, 'channel:join', { channelId: vault.id })).success, (await emit(nSocket, 'channel:join', { channelId: vault.id })).success])
  // Still let in another way (a role of their own on it): the room stays
  await http(O.cookie, 'PUT', `${base}/${vault.id}/access`, { kind: 'user', subjectId: R.id })
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${keepers.id}/members/${R.id}`)
  check('let in by name and by role', true, (await emit(rSocket, 'channel:join', { channelId: vault.id })).success)
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/roles/${keepers.id}/members/${R.id}`)
  heard.get('R').messages = 0
  await post(oSocket, vault.id, 'still for R')
  await sleep(300)
  check('losing the role leaves them in when their name still lets them in', 1, heard.get('R').messages)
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
