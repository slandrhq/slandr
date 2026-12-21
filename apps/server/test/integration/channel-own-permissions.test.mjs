// A channel moved into a category keeping its own permissions (1.0.1, SECURITY-FINDINGS S136): what it allows and denies
// stays what decides who sees it, by both routes (a drag's reorder, and PATCH). A channel in no category says it follows
// one (the column's default), so before, it followed the category from that moment, and a private channel opened to
// everyone who sees that.
import { check, cleanupLeftovers, connect, deleteAccount, emit, finish, http, joinByInvite, query, signUp, sleep } from './helpers.mjs'

const P = 'it-ownperm'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Olga Owner'), M = await signUp(P, 'member', 'Max Member', { host: false }), L = await signUp(P, 'let', 'Lena Letin', { host: false })
const sockets = []

try {
  const serverId = (await http(O.cookie, 'POST', '/api/servers', { name: 'Keeps its own' })).json.server.id
  const base = `/api/servers/${serverId}/channels`
  await joinByInvite(O, serverId, M, L)
  const make = async (body) => (await http(O.cookie, 'POST', base, body)).json.channel.id
  const ids = async () => (await query('select id from channels where server_id = $1 order by position, id', [serverId])).map((r) => r.id)
  const row = async (id) => (await query('select parent_id as parent, permissions_synced as synced, is_private as private from channels where id = $1', [id]))[0]
  const own = async (id) => (await query(`select kind, subject_id, allow::text, deny::text from channel_overrides where channel_id = $1 order by 1, 2`, [id])).map((r) => Object.values(r).join(' '))
  const move = {
    order: async (id, parent, syncPermissions) => http(O.cookie, 'PUT', `${base}/order`, { channelIds: await ids(), parents: { [id]: parent }, syncPermissions }),
    patch: (id, parent, syncPermissions) => http(O.cookie, 'PATCH', `${base}/${id}`, { parentId: parent, syncPermissions }),
  }
  const opens = async (who, id) => (await http(who.cookie, 'GET', `${base}/${id}`)).status
  const listed = async (who, id) => (await http(who.cookie, 'GET', base)).json.channels.some((c) => c.id === id)
  const everyone = (await query(`select id from roles where server_id = $1 and position = 0`, [serverId]))[0].id
  const letIn = (id, who) => http(O.cookie, 'PUT', `${base}/${id}/access`, { kind: 'user', subjectId: who.id })

  const open = await make({ name: 'Open', type: 'category' }), shut = await make({ name: 'Shut', type: 'category' })
  await http(O.cookie, 'PATCH', `${base}/${shut}`, { isPrivate: true })
  await letIn(shut, L)

  const mSocket = await connect(M), lSocket = await connect(L), oSocket = await connect(O)
  sockets.push(mSocket, lSocket, oSocket)
  const heard = { m: new Set(), l: new Set() }
  for (const [who, s] of [['m', mSocket], ['l', lSocket]]) s.onAny((event, data) => heard[who].add(`${event}:${data?.channelId ?? data?.channel?.id ?? ''}`))
  const post = (channelId, content) => emit(oSocket, 'message:send', { channelId, content, nonce: crypto.randomUUID() })

  for (const way of ['order', 'patch']) {
    const c = await make({ name: `secret-${way}`, type: 'text', isPrivate: true })
    await letIn(c, L)
    const before = await own(c)
    check(`${way}: private and in no category, a member can't open it`, [404, 200, 2], [await opens(M, c), await opens(L, c), before.length])
    heard.m.clear(); heard.l.clear()
    check(`${way}: moved into an open category, keeping its own permissions`, way === 'order' ? 204 : 200, (await move[way](c, open, false)).status)
    check(`${way}: …its row says it doesn't follow the category, and it's still private`, { parent: open, synced: false, private: true }, await row(c))
    check(`${way}: …its own permissions are as they were`, before, await own(c))
    check(`${way}: …a member still can't open it, see it in the list or follow it`, [404, false, false], [await opens(M, c), await listed(M, c), (await emit(mSocket, 'channel:join', { channelId: c })).success])
    check(`${way}: …and someone let in still can`, [200, true, true], [await opens(L, c), await listed(L, c), (await emit(lSocket, 'channel:join', { channelId: c })).success])
    await emit(oSocket, 'channel:join', { channelId: c })
    await post(c, `for those let in <@${M.id}>`)
    await sleep(400)
    const about = (who) => [...heard[who]].filter((e) => e.endsWith(c)).length
    check(`${way}: …nothing about it reaches the member's app, and its message reaches the one let in`, [0, true], [about('m'), about('l') > 0])
    check(`${way}: …its Permissions page says so`, [200, false], await http(O.cookie, 'GET', `${base}/${c}/permissions`).then((r) => [r.status, r.json.synced]))

    // The category changed, then deleted: nothing of it reaches the channel
    await http(O.cookie, 'PUT', `${base}/${open}/permissions`, { kind: 'role', subjectId: everyone, allow: '0', deny: '0' })
    check(`${way}: …a change to the category's permissions leaves it as it is`, [before, 404], [await own(c), await opens(M, c)])
    const going = await make({ name: 'Going', type: 'category' })
    await move[way](c, going, false)
    await http(O.cookie, 'DELETE', `${base}/${going}`)
    check(`${way}: …and so does deleting a category it's in`, [null, before, 404], [(await row(c)).parent, await own(c), await opens(M, c)])

    // A public channel into a private category, keeping its own: it stays open
    const pub = await make({ name: `public-${way}`, type: 'text' })
    await move[way](pub, shut, false)
    check(`${way}: a public channel kept as it is stays open in a private category`, [{ parent: shut, synced: false, private: false }, 200], [await row(pub), await opens(M, pub)])

    // What worked before: a channel that followed its old category takes its copy along
    const was = await make({ name: `followed-${way}`, type: 'text', parentId: shut })
    check(`${way}: a channel following a private category is closed`, [true, 404, 200], [(await row(was)).synced, await opens(M, was), await opens(L, was)])
    await move[way](was, open, false)
    check(`${way}: …moved keeping its permissions, it takes a copy of the old category's`, [{ parent: open, synced: false, private: true }, await own(shut), 404, 200], [await row(was), await own(was), await opens(M, was), await opens(L, was)])
    await move[way](was, null, false)
    check(`${way}: …and taken out of every category, it keeps them`, [null, await own(shut), 404], [(await row(was)).parent, await own(was), await opens(M, was)])

    // Following the new category, as asked: its own go
    await move[way](c, shut, true)
    check(`${way}: moved to follow a category, its own permissions go`, [{ parent: shut, synced: true, private: true }, [], 404, 200], [await row(c), await own(c), await opens(M, c), await opens(L, c)])
  }
} catch (err) {
  console.log('ERROR', err)
  check('no error', true, false)
} finally {
  for (const s of sockets) s.close()
  for (const u of [M, L, O]) await deleteAccount(u)
  await finish()
}
