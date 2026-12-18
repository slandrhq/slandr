// Your status (2.1): Online or Invisible. Invisible, others see you offline
// (the member list and live presence) while you're connected; switching
// back shows you online at once.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, connect, sleep } from './helpers.mjs'

const P = 'it-status'
await cleanupLeftovers(P)

const A = await signUp(P, 'a', 'Ada'), B = await signUp(P, 'b', 'Bea')
const users = [A, B]
const sockets = []

try {
  const serverId = (await http(A.cookie, 'POST', '/api/servers', { name: 'Status Server' })).json.server.id
  await joinByInvite(A, serverId, B)
  const aSocket = await connect(A)
  sockets.push(aSocket)
  await sleep(300)
  const bOnline = async () => (await http(A.cookie, 'GET', `/api/servers/${serverId}/members`)).json.members.find((m) => m.id === B.id)?.online
  const setStatus = (who, status) => http(who.cookie, 'PUT', '/api/users/me/status', { status })

  check('only online, away or invisible', 400, (await setStatus(B, 'busy')).status)
  check('go invisible while offline', 200, (await setStatus(B, 'invisible')).status)
  const bSocket = await connect(B)
  sockets.push(bSocket)
  await sleep(400)
  check('connecting invisible announces nothing', false, aSocket.received.presence.some((p) => p.userId === B.id && p.status === 'online'))
  check('the member list shows them offline', false, await bOnline())
  aSocket.received.presence.length = 0
  check('back to online', 200, (await setStatus(B, 'online')).status)
  await sleep(300)
  check('shown online at once', ['online'], aSocket.received.presence.filter((p) => p.userId === B.id).map((p) => p.status))
  check('in the member list too', true, await bOnline())
  aSocket.received.presence.length = 0
  await setStatus(B, 'invisible')
  await sleep(300)
  check('going invisible looks like leaving', ['offline'], aSocket.received.presence.filter((p) => p.userId === B.id).map((p) => p.status))
  bSocket.disconnect()
  await sleep(400)
  check('disconnecting while invisible announces nothing more', ['offline'], aSocket.received.presence.filter((p) => p.userId === B.id).map((p) => p.status))
  check('the session carries it', 'invisible', (await http(B.cookie, 'GET', '/api/auth/me')).json?.user?.presenceStatus)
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
