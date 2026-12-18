// The members route in pages and filtered (0.9.0): the panel's order (the
// Master, then by top role, then by name), the cursor, ?ids= for the app's
// people cache, ?q= by name here (nicknames count), ?roleId=, ?channelId=
// for who can see a private channel, ?online=, and the channel cap.
import { check, cleanupLeftovers, connect, deleteAccount, finish, http, joinByInvite, query, signUp, sleep, seededRole } from './helpers.mjs'

const P = 'it-members'
await cleanupLeftovers(P)

const O = await signUp(P, 'owner', 'Theo Owner'), A = await signUp(P, 'a', 'Priya Min'), B = await signUp(P, 'b', 'Jonas Mod'),
  C = await signUp(P, 'c', 'Mara Plain'), D = await signUp(P, 'd', 'Nadia Plain'), X = await signUp(P, 'x', 'Oskar Out')
const users = [O, A, B, C, D, X]
const sockets = []

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Members Server' })).json
  const serverId = created.server.id
  const base = `/api/servers/${serverId}`
  await joinByInvite(O, serverId, A, B, C, D)
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const min = seededRole(roles, 'provost'), mod = seededRole(roles, 'proctor')
  await http(O.cookie, 'PUT', `${base}/roles/${min.id}/members/${A.id}`)
  await http(O.cookie, 'PUT', `${base}/roles/${mod.id}/members/${B.id}`)
  // A nickname here (0.7.7): searches match the name shown here.
  await http(A.cookie, 'PUT', `${base}/profiles/me`, { nickname: 'Zed' })

  const list = async (qs = '', who = O) => http(who.cookie, 'GET', `${base}/members${qs}`)
  const names = (res) => (res.json?.members ?? (console.log('  ->', res.status, JSON.stringify(res.json)), [])).map((m) => m.name)

  // ------------------------------------------------------------ the first page
  const all = await list()
  check('everyone, in the panel order: the Master, then by top role, then by name', ['Theo Owner', 'Zed', 'Jonas Mod', 'Mara Plain', 'Nadia Plain'], names(all))
  check('…with the total and no next page', [5, null], [all.json.total, all.json.next])
  check('…each with their roles, color and presence as before', [true, [min.id], false, 'offline'],
    [all.json.members[0].isOwner, all.json.members[1].roleIds, all.json.members[1].online, all.json.members[1].status])
  check('outsiders get nothing', 404, (await list('', X)).status)

  // ------------------------------------------------------------ paging
  const p1 = await list('?limit=2')
  check('a page of two, and a cursor', [['Theo Owner', 'Zed'], 5, true], [names(p1), p1.json.total, !!p1.json.next])
  const p2 = await list(`?limit=2&after=${p1.json.next}`)
  check('the next page follows on', [['Jonas Mod', 'Mara Plain'], true], [names(p2), !!p2.json.next])
  const p3 = await list(`?limit=2&after=${p2.json.next}`)
  check('…to the end', [['Nadia Plain'], null], [names(p3), p3.json.next])
  check('a cursor from elsewhere is refused', 400, (await list('?after=nope')).status)
  check('limits are 1 to 500', [400, 400], [(await list('?limit=0')).status, (await list('?limit=501')).status])

  // ------------------------------------------------------------ by id (the people cache)
  const byId = await list(`?ids=${D.id},${O.id},${X.id},nobody`)
  check('by id: only those, in the panel order; unknown ids are left out', ['Theo Owner', 'Nadia Plain'], names(byId))
  check('…the total is what came back', [2, null], [byId.json.total, byId.json.next])
  check('…at most 100 ids', 400, (await list(`?ids=${Array.from({ length: 101 }, (_, i) => `u${i}`).join(',')}`)).status)

  // ------------------------------------------------------------ by name
  check('search by the start of the name here: the nickname, not the account name', [['Zed'], []], [names(await list('?q=ze')), names(await list('?q=pri'))])
  check('…or of any word in it', ['Mara Plain', 'Nadia Plain'], names(await list('?q=pla')))
  check('…case doesn\'t matter', ['Mara Plain'], names(await list('?q=MAR')))
  check('…"%" and "_" are letters', [], names(await list('?q=%')))
  check('…an empty search is the first 25', 5, names(await list('?q=')).length)

  // ------------------------------------------------------------ by role
  check('a role\'s holders', ['Zed'], names(await list(`?roleId=${min.id}`)))
  check('no role', ['Mara Plain', 'Nadia Plain'], names(await list('?roleId=none')))
  check('the Master', ['Theo Owner'], names(await list('?roleId=master')))
  check('not a role', 400, (await list('?roleId=x')).status)

  // ------------------------------------------------------------ online
  const cSocket = await connect(C)
  sockets.push(cSocket)
  await sleep(300)
  check('online now', ['Mara Plain'], names(await list('?online=1')))
  check('…and everyone else', [['Theo Owner', 'Zed', 'Jonas Mod', 'Nadia Plain'], 4], [names(await list('?online=0')), (await list('?online=0')).json.total])
  cSocket.close()
  await sleep(300)
  check('…until they go', [], names(await list('?online=1')))

  // ------------------------------------------------------------ a private channel
  const log = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'build-log', type: 'text', isPrivate: true })).json.channel
  await http(O.cookie, 'PUT', `${base}/channels/${log.id}/access`, { kind: 'user', subjectId: D.id })
  const viewers = await list(`?channelId=${log.id}`)
  check('who can see a private channel: the Master, those who manage channels, those let in', [['Theo Owner', 'Zed', 'Nadia Plain'], 3], [names(viewers), viewers.json.total])
  check('…searchable within it', ['Nadia Plain'], names(await list(`?channelId=${log.id}&q=na`)))
  const general = (await http(O.cookie, 'GET', `${base}/channels`)).json.channels.find((c) => c.name === 'chat')
  check('a public channel: everyone', 5, names(await list(`?channelId=${general.id}`)).length)
  check('a channel elsewhere: nobody', 0, names(await list(`?channelId=${log.id}`.replace(log.id, created.defaultChannelId.replace(/^./, (ch) => (ch === '0' ? '1' : '0'))))).length)
  // Asked by someone who can't see it, a private channel reads as a made-up one, byte for byte (0.10.0 F9a, S121:
  // before, its viewers were named to any member who asked)
  const asked = async (channelId) => { const r = await list(`?channelId=${channelId}`, C); return `${r.status} ${JSON.stringify(r.json)}` }
  check('…asked by a member who can\'t see it: the made-up channel\'s answer', ['200 {"members":[],"total":0,"next":null}', '200 {"members":[],"total":0,"next":null}'],
    [await asked(log.id), await asked(crypto.randomUUID())])
  check('…and by one let in: its viewers', 3, (await list(`?channelId=${log.id}`, D)).json.total)
  // A server whose @everyone isn't given View channel (the "verified role" setup): a channel nobody's View is denied in
  // is seen only by whose roles give View, and its list names only them (0.10.0 F9a, S109: before, every member)
  const everyone = roles.find((r) => r.position === 0)
  await http(O.cookie, 'PATCH', `${base}/roles/${everyone.id}`, { permissions: String(BigInt(everyone.permissions) & ~1n) })
  check('…@everyone without View: a public channel names only the Master and the Provost, who manages channels (no other role here gives View)', [['Theo Owner', 'Zed'], 2],
    [names(await list(`?channelId=${general.id}`)), (await list(`?channelId=${general.id}`)).json.total])
  await http(O.cookie, 'PATCH', `${base}/roles/${everyone.id}`, { permissions: everyone.permissions })

  // ------------------------------------------------------------ the channel cap
  const [{ n }] = await query(`select count(*)::int as n from channels where server_id = $1`, [serverId])
  await query(`insert into channels (server_id, name, type, position) select $1, 'filler-' || g, 'text', 100 + g from generate_series(1, $2) g`, [serverId, 500 - n])
  const refused = await http(O.cookie, 'POST', `${base}/channels`, { name: 'one-more', type: 'text' })
  check('a server has at most 500 channels and categories', [409, 'TOO_MANY_CHANNELS'], [refused.status, refused.json.code])
  await query(`delete from channels where server_id = $1 and name like 'filler-%'`, [serverId])
  check('…room again once one goes', 201, (await http(O.cookie, 'POST', `${base}/channels`, { name: 'one-more', type: 'text' })).status)

  await http(O.cookie, 'DELETE', base)
} finally {
  for (const s of sockets) s.close()
  for (const u of users) await deleteAccount(u)
}
await finish()
