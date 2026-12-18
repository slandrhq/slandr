// Reordering a server's channels: the whole list at once (every channel,
// private ones too, exactly once), for Manage channels holders; everyone's
// list follows live, and it's audited.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, connect, sleep } from './helpers.mjs'

const P = 'it-corder'
await cleanupLeftovers(P)

const O = await signUp(P, 'owner'), M = await signUp(P, 'member')
const users = [O, M]
const sockets = []

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Order Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${serverId}/channels`
  await joinByInvite(O, serverId, M)
  const a = (await http(O.cookie, 'POST', base, { name: 'alpha' })).json.channel
  const b = (await http(O.cookie, 'POST', base, { name: 'beta' })).json.channel
  const hidden = (await http(O.cookie, 'POST', base, { name: 'hidden' })).json.channel
  await http(O.cookie, 'PATCH', `${base}/${hidden.id}`, { isPrivate: true })
  // Categories (0.7.5) are channels too: they're listed and ordered with the rest.
  const cats = (await http(O.cookie, 'GET', base)).json.channels.filter((c) => c.type === 'category').map((c) => c.id)
  const names = async (who) => (await http(who.cookie, 'GET', base)).json.channels.filter((c) => c.type !== 'category').map((c) => c.name)
  const order = (who, ids) => http(who.cookie, 'PUT', `${base}/order`, { channelIds: [...cats, ...ids] })

  const mSocket = await connect(M)
  sockets.push(mSocket)
  let told = 0
  mSocket.on('channels:changed', () => told++)

  check('members cannot reorder', 403, (await order(M, [b.id, a.id, general, hidden.id])).status)
  check('every channel is needed', 400, (await order(O, [b.id, a.id, general])).status)
  check('each once', 400, (await order(O, [b.id, b.id, general, hidden.id])).status)
  check('only this server\'s', 400, (await order(O, [b.id, a.id, general, '00000000-0000-4000-8000-000000000000'])).status)
  check('reorder', 204, (await order(O, [b.id, hidden.id, general, a.id])).status)
  check('the new order', ['beta', 'hidden', 'chat', 'alpha'], await names(O))
  check('positions without ties', [0, 1, 2, 3, 4, 5, 6], (await query(`select position from channels where server_id = $1 order by position`, [serverId])).map((r) => r.position))
  await sleep(300)
  check('members follow it live, private ones still hidden', [1, ['beta', 'chat', 'alpha']], [told, await names(M)])
  check('audited', 1, (await query(`select 1 from audit_log where server_id = $1 and action = 'channel.reorder'`, [serverId])).length)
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
