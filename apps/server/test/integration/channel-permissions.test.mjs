// 0.7.5, per-channel permissions and categories: allow and deny for a role
// or a person on top of their roles (@everyone, then roles with a deny
// winning, then the person); who may change them; private channels as a
// View channel deny; categories, synced channels, moving and folding.
import crypto from 'node:crypto'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, joinByInvite, connect, emit, seededRole } from './helpers.mjs'

const P = 'it-chperm'
await cleanupLeftovers(P)
const users = []
const sockets = []
const VIEW = 1n, SEND = 2n, PIN = 1n << 18n, SPEAK = 1n << 7n, MANAGE_CHANNELS = 1n << 10n
const bits = (n) => String(n)
const send = (socket, channelId, content) => emit(socket, 'message:send', { channelId, content, nonce: crypto.randomUUID() })

try {
  const O = await signUp(P, 'owner', 'Olive Owner'), M = await signUp(P, 'mini', 'Mia Ministrator'), A = await signUp(P, 'artist', 'Ari Artist'),
    U = await signUp(P, 'user', 'Una User'), H = await signUp(P, 'helper', 'Hal Helper')
  users.push(O, M, A, U, H)
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Perm Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${serverId}`
  await joinByInvite(O, serverId, M, A, U, H)
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const ministrator = seededRole(roles, 'provost'), everyone = roles.find((r) => r.isEveryone)
  await http(O.cookie, 'PUT', `${base}/roles/${ministrator.id}/members/${M.id}`)
  const artists = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Artists' })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${artists.id}/members/${A.id}`)
  const helpers = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Helpers', permissions: bits(MANAGE_CHANNELS | VIEW | SEND | 4n) })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${helpers.id}/members/${H.id}`)

  // ------------------------------------------------------------ categories to start with
  const list = async (who) => (await http(who.cookie, 'GET', `${base}/channels`)).json.channels
  const first = await list(O)
  const cats = first.filter((c) => c.type === 'category')
  check('a new server starts with three categories', ['Text channels', 'Voice channels', 'Pages'], cats.sort((a, b) => a.position - b.position).map((c) => c.name))
  const textCat = cats.find((c) => c.name === 'Text channels')
  check('#chat is in Text channels, synced', [textCat.id, true], [first.find((c) => c.id === general).parentId, first.find((c) => c.id === general).permissionsSynced])

  // ------------------------------------------------------------ overrides
  const ann = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'announcements', type: 'text', parentId: textCat.id })).json.channel.id
  const perms = (who, ch = ann) => http(who.cookie, 'GET', `${base}/channels/${ch}/permissions`)
  const put = (who, kind, id, allow, deny, ch = ann) => http(who.cookie, 'PUT', `${base}/channels/${ch}/permissions/${kind}/${id}`, { allow: bits(allow), deny: bits(deny) })
  check('members can’t see a channel’s permissions', 403, (await perms(U)).status)
  const shown = (await perms(O)).json
  check('@everyone is always listed; the text channel’s permissions are offered', [true, true, false],
    [shown.subjects.some((s) => s.id === everyone.id), (BigInt(shown.available) & SEND) !== 0n, (BigInt(shown.available) & SPEAK) !== 0n])
  check('@everyone can’t post in #announcements', 200, (await put(O, 'role', everyone.id, 0n, SEND)).status)
  const sU = await connect(U), sM = await connect(M), sA = await connect(A)
  sockets.push(sU, sM, sA)
  check('so Una can’t', false, (await send(sU, ann, 'hello')).success)
  check('Ministrators can again', [200, true], [(await put(O, 'role', ministrator.id, SEND, 0n)).status, (await send(sM, ann, 'Shop closed Saturday.')).success])
  check('a person’s allow beats @everyone’s deny', [200, true], [(await put(O, 'user', U.id, SEND, 0n)).status, (await send(sU, ann, 'Thanks!')).success])
  await put(O, 'user', U.id, 0n, 0n)
  await put(O, 'role', artists.id, SEND, 0n)
  await put(O, 'role', helpers.id, 0n, SEND)
  await http(O.cookie, 'PUT', `${base}/roles/${helpers.id}/members/${A.id}`)
  check('among roles a deny beats an allow', false, (await send(sA, ann, 'Both roles')).success)
  await put(O, 'user', A.id, SEND, 0n)
  check('…and the person’s own allow beats both', true, (await send(sA, ann, 'Mine wins')).success)
  check('a person’s deny beats their roles’ allow', true, await put(O, 'user', A.id, 0n, SEND).then(async () => !(await send(sA, ann, 'nope')).success))
  check('the composer’s answer: what you can do here', false, (await http(U.cookie, 'GET', `${base}/channels/${ann}`)).status === 404)

  // ------------------------------------------------------------ who may change them
  check('only permissions for this kind of channel', 400, (await put(O, 'role', everyone.id, 0n, SPEAK)).status)
  check('never both at once', 400, (await put(O, 'role', everyone.id, SEND, SEND)).status)
  check('a role at your rank or above: no', 403, (await put(M, 'role', ministrator.id, 0n, 0n)).status)
  check('a role below you: yes', 200, (await put(M, 'role', artists.id, 0n, PIN)).status)
  check('only permissions you hold yourself', 403, (await put(H, 'role', everyone.id, PIN, SEND)).status)
  check('the roles above you show as not yours', false, (await perms(M)).json.subjects.find((s) => s.id === ministrator.id).editable)
  check('changes are in the audit log', true, (await query(`select 1 from audit_log where server_id = $1 and action = 'channel.permissions'`, [serverId])).length > 3)

  // ------------------------------------------------------------ private channels are a View channel deny
  const secret = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'secret', type: 'text', isPrivate: true, parentId: textCat.id })).json.channel
  check('made private: @everyone denied View channel', [true, String(VIEW)], [secret.isPrivate, (await perms(O, secret.id)).json.subjects.find((s) => s.id === everyone.id).deny])
  check('hidden from members', [false, 404], [(await list(U)).some((c) => c.id === secret.id), (await http(U.cookie, 'GET', `${base}/channels/${secret.id}`)).status])
  check('letting a role in (the simple way) is a View channel allow', 204, (await http(O.cookie, 'PUT', `${base}/channels/${secret.id}/access`, { kind: 'role', subjectId: artists.id })).status)
  check('…so Ari sees it, Una doesn’t', [true, false], [(await list(A)).some((c) => c.id === secret.id), (await list(U)).some((c) => c.id === secret.id)])
  check('a person denied View can’t see a public one', [200, false], [(await put(O, 'user', U.id, 0n, VIEW, general)).status, (await list(U)).some((c) => c.id === general)])
  await put(O, 'user', U.id, 0n, 0n, general)
  check('making it public again', [200, false], await http(O.cookie, 'PATCH', `${base}/channels/${secret.id}`, { isPrivate: false }).then((r) => [r.status, r.json.channel.isPrivate]))

  // ------------------------------------------------------------ categories
  const staff = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'Staff only', type: 'category', isPrivate: true })).json.channel
  check('a category’s name is any text', ['Staff only', 'category'], [staff.name, staff.type])
  check('a channel’s still isn’t', 400, (await http(O.cookie, 'POST', `${base}/channels`, { name: 'Mod Chat', type: 'text' })).status)
  const modchat = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'mod-chat', type: 'text', parentId: staff.id })).json.channel
  check('a channel made in a private category follows it', [true, false], [(await perms(O, modchat.id)).json.synced, (await list(U)).some((c) => c.id === modchat.id)])
  check('…the category’s allows reach it', [200, true], [(await put(O, 'user', U.id, VIEW, 0n, staff.id)).status, (await list(U)).some((c) => c.id === modchat.id)])
  check('changing its own unsyncs it, keeping a copy', [200, false, true],
    await put(O, 'role', artists.id, VIEW, 0n, modchat.id).then(async (r) => [r.status, r.json.synced, r.json.subjects.some((s) => s.id === U.id)]))
  check('so the category no longer reaches it', true, await put(O, 'user', U.id, 0n, 0n, staff.id).then(async () => (await list(U)).some((c) => c.id === modchat.id)))
  check('sync again', [200, true, false], await http(O.cookie, 'POST', `${base}/channels/${modchat.id}/permissions/sync`).then(async (r) => [r.status, r.json.synced, (await list(U)).some((c) => c.id === modchat.id)]))
  const lfg = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'lfg', type: 'text', parentId: textCat.id })).json.channel
  check('moving a channel in, keeping its own permissions', [200, false, true], await http(O.cookie, 'PATCH', `${base}/channels/${lfg.id}`, { parentId: staff.id, syncPermissions: false })
    .then(async (r) => [r.status, r.json.channel.permissionsSynced, (await list(U)).some((c) => c.id === lfg.id)]))
  const all = (await list(O)).sort((a, b) => a.position - b.position).map((c) => c.id)
  check('reordering can move one into a category, synced', [204, staff.id, false],
    await http(O.cookie, 'PUT', `${base}/channels/order`, { channelIds: all, parents: { [ann]: staff.id } })
      .then(async (r) => [r.status, (await list(O)).find((c) => c.id === ann).parentId, (await list(U)).some((c) => c.id === ann)]))
  check('a category can’t go in a category', 400, (await http(O.cookie, 'PATCH', `${base}/channels/${staff.id}`, { parentId: textCat.id })).status)
  check('folding is yours, on every device', [204, true, false],
    await http(U.cookie, 'PUT', `${base}/channels/${textCat.id}/fold`, { folded: true })
      .then(async (r) => [r.status, (await list(U)).find((c) => c.id === textCat.id).folded, (await list(O)).find((c) => c.id === textCat.id).folded]))
  check('deleting a category keeps its channels and what they were', [204, null, false],
    await http(O.cookie, 'DELETE', `${base}/channels/${staff.id}`).then(async (r) => [r.status, (await list(O)).find((c) => c.id === modchat.id).parentId, (await list(U)).some((c) => c.id === modchat.id)]))

  // ------------------------------------------------------------ cleaning up after roles and people
  await http(O.cookie, 'DELETE', `${base}/roles/${artists.id}`)
  check('a deleted role’s permissions go', 0, (await query(`select 1 from channel_overrides where subject_id = $1`, [artists.id])).length)
  await put(O, 'user', U.id, SEND, 0n)
  await http(O.cookie, 'DELETE', `${base}/members/${U.id}`)
  check('so do someone’s who leaves', 0, (await query(`select 1 from channel_overrides where subject_id = $1`, [U.id])).length)

  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
} catch (err) {
  check(`suite finished (${String(err).split('\n')[0]})`, true, false)
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
}
await finish()
