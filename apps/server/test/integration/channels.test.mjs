// Channel routes: CRUD, naming rules, owner permissions, cross-server
// isolation, id validation.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers } from './helpers.mjs'

const P = 'it-ch'
await cleanupLeftovers(P)
const A = await signUp(P, 'a'), B = await signUp(P, 'b')

const created = await http(A.cookie, 'POST', '/api/servers', { name: 'Server One' })
check('create server', 201, created.status)
const S1 = created.json.server.id, general = created.json.defaultChannelId
check('defaultChannelId returned', true, typeof general === 'string')

const list = await http(A.cookie, 'GET', `/api/servers/${S1}/channels`)
check('list channels', 200, list.status)
check('list is [general], in Text channels (0.7.5)', [['chat'], ['Text channels', 'Voice channels', 'Pages']], [list.json.channels.filter((c) => c.type !== 'category').map((c) => c.name), list.json.channels.filter((c) => c.type === 'category').map((c) => c.name)])

const random = await http(A.cookie, 'POST', `/api/servers/${S1}/channels`, { name: 'random', topic: 'anything goes' })
check('owner creates channel', 201, random.status)
check('new channel goes last', 1, random.json.channel.position)
const R = random.json.channel.id
check('invalid name rejected', 400, (await http(A.cookie, 'POST', `/api/servers/${S1}/channels`, { name: 'Bad Name' })).status)

check('get channel', 200, (await http(A.cookie, 'GET', `/api/servers/${S1}/channels/${R}`)).status)
const patched = await http(A.cookie, 'PATCH', `/api/servers/${S1}/channels/${R}`, { topic: 'updated topic' })
check('update topic', [200, 'updated topic'], [patched.status, patched.json.channel.topic])
check('rename to invalid name rejected', 400, (await http(A.cookie, 'PATCH', `/api/servers/${S1}/channels/${R}`, { name: 'Has Spaces' })).status)
check('owner can update their server', 200, (await http(A.cookie, 'PATCH', `/api/servers/${S1}`, { name: 'Server One Renamed' })).status)

// Non-members get 404 everywhere, so the server's existence isn't revealed.
check('non-member lists channels', 404, (await http(B.cookie, 'GET', `/api/servers/${S1}/channels`)).status)
check('non-member creates channel', 404, (await http(B.cookie, 'POST', `/api/servers/${S1}/channels`, { name: 'intruder' })).status)
check('non-member deletes channel', 404, (await http(B.cookie, 'DELETE', `/api/servers/${S1}/channels/${general}`)).status)

// A channel id from server 1 used under server 2's path.
const S2 = (await http(A.cookie, 'POST', '/api/servers', { name: 'Server Two' })).json.server.id
check('cross-server get', 404, (await http(A.cookie, 'GET', `/api/servers/${S2}/channels/${R}`)).status)
check('cross-server update', 404, (await http(A.cookie, 'PATCH', `/api/servers/${S2}/channels/${R}`, { topic: 'hijack' })).status)
check('cross-server delete', 404, (await http(A.cookie, 'DELETE', `/api/servers/${S2}/channels/${R}`)).status)

check('delete channel', 204, (await http(A.cookie, 'DELETE', `/api/servers/${S1}/channels/${R}`)).status)
check('deleted channel is gone', 404, (await http(A.cookie, 'GET', `/api/servers/${S1}/channels/${R}`)).status)

check('invalid server id is 404, not 500', 404, (await http(A.cookie, 'GET', '/api/servers/not-a-uuid')).status)
check('invalid channel id is 404, not 500', 404, (await http(A.cookie, 'GET', `/api/servers/${S1}/channels/not-a-uuid`)).status)

// Cleanup: servers first (owners can't delete their account), then users.
await http(A.cookie, 'DELETE', `/api/servers/${S1}`)
await http(A.cookie, 'DELETE', `/api/servers/${S2}`)
check('cleanup', [200, 200], [(await deleteAccount(A)).status, (await deleteAccount(B)).status])
await finish()
