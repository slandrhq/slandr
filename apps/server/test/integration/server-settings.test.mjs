// Server settings: members carry their top role, color and owner flag;
// renaming and deleting a server reach members live; icons can't be set by
// URL; leaving drops you from the server.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, sleep, seededRole } from './helpers.mjs'

const P = 'it-srv'
await cleanupLeftovers(P)

const O = await signUp(P, 'owner', 'Srv Owner'), M = await signUp(P, 'min', 'Srv Min'), U = await signUp(P, 'user', 'Srv User')
const sockets = []

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Settings Server', description: 'first' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  await joinByInvite(O, serverId, M, U)
  const roles = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  const ministrator = seededRole(roles, 'provost'), moderator = seededRole(roles, 'proctor')
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${ministrator.id}/members/${M.id}`)
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${moderator.id}/members/${M.id}`)

  // ------------------------------------------------------------ members
  const members = (await http(U.cookie, 'GET', `/api/servers/${serverId}/members`)).json.members
  const byId = Object.fromEntries(members.map((m) => [m.id, m]))
  check('owner flagged', [true, false, false], [O, M, U].map((u) => byId[u.id].isOwner))
  check('top role is the highest held', 'Provost', byId[M.id].role?.name)
  check('color from highest colored role', '#5b47b0', byId[M.id].color)
  check('plain member: no role, no color', [null, null], [byId[U.id].role, byId[U.id].color])
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/roles/${ministrator.id}`, { color: null })
  const recolored = (await http(U.cookie, 'GET', `/api/servers/${serverId}/members`)).json.members.find((m) => m.id === M.id)
  check('uncolored top role: color falls to the next colored role', ['Provost', '#2f7d70'], [recolored.role?.name, recolored.color])

  // ------------------------------------------------------------ rename, live
  const us = await connect(U)
  sockets.push(us)
  const events = { updated: [], deleted: [] }
  us.on('server:updated', (e) => events.updated.push(e))
  us.on('server:deleted', (e) => events.deleted.push(e))
  check('member joins #chat', true, (await emit(us, 'channel:join', { channelId: general })).success)
  await sleep(200)

  check('member cannot rename', 403, (await http(U.cookie, 'PATCH', `/api/servers/${serverId}`, { name: 'Mine' })).status)
  const renamed = await http(O.cookie, 'PATCH', `/api/servers/${serverId}`, { name: '  Renamed Server  ', description: 'second' })
  check('owner renames (trimmed)', [200, 'Renamed Server', 'second'], [renamed.status, renamed.json?.server?.name, renamed.json?.server?.description])
  await sleep(300)
  check('rename is live', ['Renamed Server'], events.updated.map((e) => e.server.name))
  check('blank name refused', 400, (await http(O.cookie, 'PATCH', `/api/servers/${serverId}`, { name: '   ' })).status)
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}`, { iconUrl: 'https://tracker.example/pixel.png' })
  check('icon cannot be set by URL', null, (await http(O.cookie, 'GET', `/api/servers/${serverId}`)).json.server.iconUrl)

  // ------------------------------------------------------------ what a member sees of the server (0.9.18)
  // What GET /api/servers says of each; its safety rules, link rules, raid numbers and lockdown only to moderators
  const SUMMARY = ['bannerDesign', 'bannerInApp', 'bannerUrl', 'createdAt', 'demoAt', 'demoHelpChannelId', 'description', 'iconColor', 'iconLabel', 'iconStyle', 'iconUrl', 'id', 'name', 'ownerId', 'ownerTitle', 'requireVerifiedEmail']
  const SAFETY = ['lockedDownAt', 'lockedDownUntil', 'newMemberNeedsEmail', 'newMemberWaitMinutes', 'raidAt', 'raidCount', 'spamLimits']
  const keysOf = async (who) => Object.keys((await http(who.cookie, 'GET', `/api/servers/${serverId}`)).json.server).sort()
  check('a member gets the server’s summary and nothing else', SUMMARY, await keysOf(U))
  check('a moderator gets where it stands as well, and still not its rules', [...SUMMARY, ...SAFETY].sort(), await keysOf(M))
  const ms = await connect(M)
  sockets.push(ms)
  const heard = { U: [], M: [] }
  us.on('server:safety', (e) => heard.U.push(e))
  ms.on('server:safety', (e) => heard.M.push(e))
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { lockdown: true })
  await sleep(400)
  check('a lockdown: its moderators hear it, and who did it', [serverId, true, 'Srv Owner'], [heard.M.at(-1)?.serverId, !!heard.M.at(-1)?.lockedDownAt, heard.M.at(-1)?.lockedDownBy])
  check('…everyone else only that the wait may have changed', [[serverId], ['newMemberWaitMinutes', 'serverId']], [heard.U.map((e) => e.serverId), Object.keys(heard.U.at(-1) ?? {}).sort()])
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { lockdown: false })

  // ------------------------------------------------------------ leave
  check('owner cannot leave', 400, (await http(O.cookie, 'DELETE', `/api/servers/${serverId}/leave`)).status)
  check('member leaves', 204, (await http(M.cookie, 'DELETE', `/api/servers/${serverId}/leave`)).status)
  check('gone from their list', false, (await http(M.cookie, 'GET', '/api/servers')).json.servers.some((s) => s.id === serverId))

  // ------------------------------------------------------------ delete, live
  check('member cannot delete', 403, (await http(U.cookie, 'DELETE', `/api/servers/${serverId}`)).status)
  check('owner deletes', 204, (await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)).status)
  await sleep(300)
  check('delete is live', [serverId], events.deleted.map((e) => e.serverId))
  // A socket that had joined one of its channels no longer gets anything
  // from it (the room is emptied), and can't rejoin.
  check('channel gone', false, (await emit(us, 'channel:join', { channelId: general })).success)
} catch (err) {
  check('suite completed', true, String(err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of [O, M, U]) await deleteAccount(u)
}
await finish()
