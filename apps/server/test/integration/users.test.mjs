// Profiles, sign-up validation, public profile visibility, account deletion.
import { randomUUID } from 'node:crypto'
import { check, finish, http, query, signUp, deleteAccount, cleanupLeftovers, connect, emit, joinByInvite, T, PASSWORD, checkAnswer } from './helpers.mjs'

const P = 'it-us'
await cleanupLeftovers(P)
const A = await signUp(P, 'a', 'User a'), B = await signUp(P, 'b', 'User b'), C = await signUp(P, 'c', 'User c')

// --- profile updates (Better Auth update-user + shared schema hook)
check('update name', 200, (await http(A.cookie, 'POST', '/api/auth/update-user', { name: 'Alice Renamed' })).status)
check('name persisted', 'Alice Renamed', (await http(A.cookie, 'GET', '/api/auth/me')).json.user.name)
check('name too short rejected', 400, (await http(A.cookie, 'POST', '/api/auth/update-user', { name: 'x' })).status)
check('avatar URL rejected (uploads only)', 400, (await http(A.cookie, 'POST', '/api/auth/update-user', { image: 'https://example.com/a.png' })).status)
check('sign-up enforces name rule', 400,
  (await http(null, 'POST', '/api/auth/sign-up/email', { email: `${P}-short-${T}@test.local`, password: PASSWORD, name: 'x' }, await checkAnswer('sign-up'))).status)
check('sign-up rejects avatar URL', 400,
  (await http(null, 'POST', '/api/auth/sign-up/email', { email: `${P}-img-${T}@test.local`, password: PASSWORD, name: 'Img User', image: 'https://example.com/t.png' }, await checkAnswer('sign-up'))).status)

// --- fixture: A owns a server, B joins by invite and posts, C is a stranger
const made = await http(A.cookie, 'POST', '/api/servers', { name: 'User Test Server' })
const S = made.json.server.id, G = made.json.defaultChannelId
check('B joins by invite', 200, (await joinByInvite(A, S, B))[0].status)
const sb = await connect(B)
await emit(sb, 'channel:join', { channelId: G })
check("B's message sent over socket", true, (await emit(sb, 'message:send', { nonce: randomUUID(), channelId: G, content: 'hello from B' })).success)
sb.disconnect()

// --- GET /api/users/:userId
const prof = await http(A.cookie, 'GET', `/api/users/${B.id}`)
check('profile of server-mate', 200, prof.status)
check('profile fields are public only', ['banner', 'bannerColor', 'bannerDesign', 'bio', 'bot', 'customStatus', 'demo', 'id', 'image', 'name'], Object.keys(prof.json.user).sort())
check('…none of their own settings, “Always show sensitive pictures” (0.9.18) among them', false, JSON.stringify(prof.json).includes('showSensitive'))
check('own profile', 200, (await http(A.cookie, 'GET', `/api/users/${A.id}`)).status)
check("stranger can't see profile", 404, (await http(C.cookie, 'GET', `/api/users/${A.id}`)).status)
check('unknown id', 404, (await http(A.cookie, 'GET', '/api/users/does-not-exist')).status)
check('signed out', 401, (await http(null, 'GET', `/api/users/${A.id}`)).status)

// --- a banner made in the app (0.9.21)
// (a jsonb column keeps its keys in its own order: compared with them sorted)
const keysSorted = (o) => (o ? Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b))) : o)
const madeBanner = keysSorted({ kind: 'pattern', colors: ['#2f6f5e', '#4f9a84'], pattern: 'dots', scale: 1.5, text: 'Support main' })
check('a made banner needs a design of its shape', [400, 400], [(await http(B.cookie, 'PUT', '/api/users/me/banner-design', { design: { kind: 'zigzag', colors: ['#2f6f5e'] } })).status, (await http(B.cookie, 'PUT', '/api/users/me/banner-design', { design: { kind: 'color', colors: ['green'] } })).status])
check('B makes one, kept as a description', [200, madeBanner], await http(B.cookie, 'PUT', '/api/users/me/banner-design', { design: madeBanner }).then((r) => [r.status, keysSorted(r.json.bannerDesign)]))
check('…a server-mate sees it on B’s profile', madeBanner, keysSorted((await http(A.cookie, 'GET', `/api/users/${B.id}`)).json.user.bannerDesign))
check('…and as B’s banner in the server, the server’s own made one over it', [madeBanner, 'gradient'], await (async () => {
  const before = (await http(A.cookie, 'GET', `/api/servers/${S}/profiles/${B.id}`)).json.profile.bannerDesign
  await http(B.cookie, 'PUT', `/api/servers/${S}/profiles/me`, { bannerDesign: { kind: 'gradient', colors: ['#5b3e9a', '#d9572b'], angle: 90 } })
  return [keysSorted(before), (await http(A.cookie, 'GET', `/api/servers/${S}/profiles/${B.id}`)).json.profile.bannerDesign?.kind]
})())
check('…which the members list carries too', 'gradient', (await http(A.cookie, 'GET', `/api/servers/${S}/members?ids=${B.id}`)).json.members?.find((m) => m.id === B.id)?.bannerDesign?.kind)
check('its one line stays one: breaks become spaces, control and direction characters go', 'line one line two abcdef', (await http(B.cookie, 'PUT', '/api/users/me/banner-design', { design: { kind: 'color', colors: ['#2f6f5e'], text: 'line one\r\nline two abc\u202edef\u0007' } })).json.bannerDesign?.text)
check('null removes it', [200, null], await http(B.cookie, 'PUT', '/api/users/me/banner-design', { design: null }).then((r) => [r.status, r.json.bannerDesign]))

// --- account deletion
const blocked = await http(A.cookie, 'POST', '/api/auth/delete-user', { password: PASSWORD })
check('owner blocked from deleting', 409, blocked.status)
check('409 lists the owned server', S, blocked.json.ownedServers?.[0]?.id)
check('wrong password rejected', 400, (await http(B.cookie, 'POST', '/api/auth/delete-user', { password: 'wrong-password' })).status)
check('member deletes account', 200, (await deleteAccount(B)).status)
check('user row gone', '0', (await query('select count(*) from "user" where id = $1', [B.id]))[0].count)
check('membership removed', '0', (await query('select count(*) from server_members where user_id = $1', [B.id]))[0].count)
const [msg] = await query('select content, author_id from messages where channel_id = $1', [G])
check('message kept, author nulled', { content: 'hello from B', author_id: null }, msg)
check("deleted user's session is dead", 401, (await http(B.cookie, 'GET', '/api/auth/me')).status)

check('owner deletes server', 204, (await http(A.cookie, 'DELETE', `/api/servers/${S}`)).status)
check('owner deletes account after', 200, (await deleteAccount(A)).status)
check('stranger deletes account', 200, (await deleteAccount(C)).status)
await finish()
