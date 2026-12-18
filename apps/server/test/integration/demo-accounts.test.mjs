// 0.9.19: demo accounts, the showcase server's cast. Made by whoever holds Manage users on Instance admin → Users, with
// no email and no password; they post with a token (like a bot's) that turning them back cuts off, and nobody can
// sign in to one.
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, cookieOf, notConfirmed, connect, emit, joinByInvite, lkJoined, lkLeft, sleep, setRank, confirm, fixtureInvite, deleteInvite, BASE, ORIGIN, PASSWORD, REPO, checkAnswer } from './helpers.mjs'

const { io } = createRequire(`${REPO}/apps/client/package.json`)('socket.io-client')
const P = 'it-p4-demo'
await cleanupLeftovers(P)
const users = []
const sockets = []
const demoIds = []

/** A request with a token in the Authorization header, no cookie. */
async function asToken(token, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { Origin: ORIGIN, Authorization: `Bearer ${token}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  return { status: res.status, json }
}

/** A socket with a token in the handshake's auth. */
const connectToken = (token) =>
  new Promise((resolve, reject) => {
    const s = io(BASE, { auth: { token }, extraHeaders: { Origin: ORIGIN }, transports: ['websocket'], reconnection: false, forceNew: true })
    s.received = { messages: [] }
    s.on('message:new', (m) => s.received.messages.push(m))
    s.on('connect', () => resolve(s))
    s.on('connect_error', (e) => reject(new Error(e.message)))
  })
const send = (socket, channelId, content) => emit(socket, 'message:send', { channelId, content, nonce: crypto.randomUUID() })
const auditOf = (targetId) => query(`select action, category from audit_log where target_user_id = $1 order by created_at`, [targetId])

try {
  const A = await signUp(P, 'a', 'Ada Admin')
  const H = await signUp(P, 'h', 'Hal Host')
  const C = await signUp(P, 'c', 'Cy Member', { host: false })
  users.push(A, H, C)
  await setRank(A.id, 'admin')
  const clubName = `Demo Club ${Date.now()}`
  const created = (await http(A.cookie, 'POST', '/api/servers', { name: clubName })).json
  const serverId = created.server.id, general = created.defaultChannelId

  // ------------------------------------------------------------ making one
  check('a Host (no Manage users) can’t make a demo account', 403, (await http(H.cookie, 'POST', '/api/instance/demo-accounts', { name: 'Nope' })).status)
  check('…nor a User', 403, (await http(C.cookie, 'POST', '/api/instance/demo-accounts', { name: 'Nope' })).status)
  check('a name that’s too short is refused', 400, (await http(A.cookie, 'POST', '/api/instance/demo-accounts', { name: 'x' })).status)
  // A token posts as the account long after the session that made it: Confirm it's you first, as for a bot's
  await notConfirmed(A)
  check('making one asks Confirm it’s you first', [403, 'CONFIRM_FIRST'], await http(A.cookie, 'POST', '/api/instance/demo-accounts', { name: 'Mara Demo' }).then((r) => [r.status, r.json?.code]))
  await confirm(A)
  const made = await http(A.cookie, 'POST', '/api/instance/demo-accounts', { name: '  Mara Demo ', bio: 'Video lead.' })
  check('an Admin makes one, with its token shown once', [201, true, 'Mara Demo', true], [made.status, made.json?.token?.startsWith('slandr_'), made.json?.user?.name, made.json?.user?.demo])
  const mara = made.json.user
  demoIds.push(mara.id)
  let token = made.json.token
  check('no email: an address under demo.invalid; nothing to confirm; shown offline; the User role; a date it became one', [`${mara.id}@demo.invalid`, true, 'invisible', 'user', true],
    await query(`select u.email, u.email_verified, u.presence_status, r.builtin, u.demo_at is not null demo from "user" u left join instance_roles r on r.id = u.instance_role_id where u.id = $1`, [mara.id])
      .then(([r]) => [r.email, r.email_verified, r.presence_status, r.builtin, r.demo]))
  check('…and no sign-in account at all (no password)', 0, (await query(`select count(*)::int n from account where user_id = $1`, [mara.id]))[0].n)
  check('only a hash of the token is kept', [true], await query(`select hash from bot_tokens where bot_id = $1`, [mara.id]).then((rows) => rows.map((r) => r.hash !== token && r.hash.length === 64)))

  // ------------------------------------------------------------ its token
  const me = await asToken(token, 'GET', '/api/users/me')
  check('the token works on the API as the demo account', [200, mara.id, false], [me.status, me.json?.user?.id, me.json?.user?.bot])
  check('a made-up token is not signed in', 401, (await asToken('slandr_' + 'x'.repeat(40), 'GET', '/api/users/me')).status)
  const viaAuth = await asToken(token, 'GET', '/api/auth/get-session')
  check('Better Auth’s own routes ignore the token', [200, null], [viaAuth.status, viaAuth.json?.user ?? null])
  // What every count says before it joins: the server's card, Find a server, the front page, the invite preview,
  // Instance admin's servers and the Master's row on Users
  // Made public as its Master does, holding Public servers (A is an Admin): the server keeps whether any server is public
  // in memory, so one made public straight in the database has no front page on an instance with none (CI's)
  check('its Master makes the server public, its count shown', [200, true, true], await http(A.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'on', showMemberCount: true })
    .then((r) => [r.status, r.json?.public?.public, r.json?.public?.showMemberCount]))
  const code = (await http(A.cookie, 'POST', `/api/servers/${serverId}/invites`, {})).json.invite.code
  const counts = async () => {
    const mine = (await http(A.cookie, 'GET', '/api/servers')).json.servers.find((x) => x.id === serverId)
    const found = (await http(null, 'GET', '/api/public-servers')).json.servers.find((x) => x.id === serverId)
    const landing = await fetch(`${BASE}/landing`).then((r) => r.text())
    const card = landing.slice(landing.indexOf(clubName)).match(/(\d+) members?/)?.[1]
    const preview = (await http(null, 'GET', `/api/invites/${code}`)).json.server
    const adminList = (await http(A.cookie, 'GET', '/api/instance/servers')).json.servers.find((x) => x.id === serverId)
    const owner = (await http(A.cookie, 'GET', `/api/instance/users/${A.id}`)).json.user.ownedServers.find((x) => x.id === serverId)
    const total = (await http(A.cookie, 'GET', `/api/servers/${serverId}/members?demo=0`)).json.total
    return [mine?.memberCount, found?.memberCount, Number(card), preview?.memberCount, adminList?.memberCount, owner?.memberCount, total]
  }
  const before = await counts()
  check('before: one member everywhere', [1, 1, 1, 1, 1, 1, 1], before)
  check('it joins a server with an invite, through the API like anyone', 200, (await asToken(token, 'POST', `/api/invites/${code}/accept`)).status)
  check('a demo account is left out of every count: the server list, Find a server, the front page, the invite preview, Instance admin’s servers and Users, the members panel’s total', before, await counts())
  const all = (await http(A.cookie, 'GET', `/api/servers/${serverId}/members`)).json
  const onlyDemo = (await http(A.cookie, 'GET', `/api/servers/${serverId}/members?demo=1`)).json
  check('…while Server settings → Members (no filter) lists it, and demo=1 lists only it', [2, true, 1, [mara.id]], [all.total, all.members.some((m) => m.id === mara.id), onlyDemo.total, onlyDemo.members.map((m) => m.id)])
  check('…and a name search still finds it (the mention picker)', [mara.id], (await http(A.cookie, 'GET', `/api/servers/${serverId}/members?q=mara`)).json.members.map((m) => m.id))
  check('a bad demo filter is refused', 400, (await http(A.cookie, 'GET', `/api/servers/${serverId}/members?demo=yes`)).status)
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'off' })
  const cast = (await http(A.cookie, 'POST', `/api/servers/${serverId}/roles`, { name: 'Cast' })).json.role
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/roles/${cast.id}/members/${mara.id}`)
  // Instance admin → Roles counts the instance's people: not demo accounts
  const userRole = (await http(A.cookie, 'GET', '/api/instance/roles')).json.roles.find((r) => r.builtin === 'user')
  const [{ n: holders }] = await query(`select count(*)::int n from "user" where role = 'member' and demo_at is null and (instance_role_id = $1 or instance_role_id is null)`, [userRole.id])
  check('Instance admin → Roles leaves demo accounts out of a role’s holders', holders, userRole.memberCount)
  check('a role’s holders count it (Server settings → Roles)', 1, (await http(A.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles.find((r) => r.id === cast.id)?.memberCount)
  const ds = await connectToken(token)
  sockets.push(ds)
  check('the token works on the socket', true, ds.connected)
  check('…and it posts there', true, (await send(ds, general, 'Scrim night is Friday.')).success)

  // ------------------------------------------------------------ how it looks
  await joinByInvite(A, serverId, C)
  const DEMO_PICTURE = '/demo-avatar.svg'
  const cs = await connect(C)
  sockets.push(cs)
  await http(C.cookie, 'POST', `/api/servers/${serverId}/channels/${general}/join`).catch(() => {})
  await emit(cs, 'channel:join', { channelId: general })
  await send(ds, general, 'Bring your own headset.')
  await sleep(300)
  const live = cs.received.messages.find((m) => m.content === 'Bring your own headset.')
  check('its messages come with the demo picture and the demo mark', [DEMO_PICTURE, true, false], [live?.author?.image, live?.author?.demo, live?.author?.bot])
  const history = (await http(C.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).json.messages.find((m) => m.content === 'Scrim night is Friday.')
  check('…in the history too', [DEMO_PICTURE, true], [history?.author?.image, history?.author?.demo])
  const profile = (await http(C.cookie, 'GET', `/api/users/${mara.id}`)).json.user
  check('its profile: the demo picture, marked demo', [DEMO_PICTURE, true], [profile?.image, profile?.demo])
  const listed = (await http(C.cookie, 'GET', `/api/servers/${serverId}/members?ids=${mara.id}`)).json.members[0]
  check('in the members list: the demo picture, marked demo, never online though connected', [DEMO_PICTURE, true, false], [listed?.image, listed?.demo, listed?.online])
  const online = (await http(C.cookie, 'GET', `/api/servers/${serverId}/members?online=1`)).json.members.map((m) => m.id)
  check('…never among those online', false, online.includes(mara.id))
  const admin = (await http(A.cookie, 'GET', `/api/instance/users/${mara.id}`)).json.user
  check('Instance admin → Users: no email (not its made-up address), marked demo, the demo picture', [null, true, true, DEMO_PICTURE], [admin?.email, admin?.noEmail, admin?.demo, admin?.image])
  check('…an ordinary account keeps its email there', [C.email, false, false], await http(A.cookie, 'GET', `/api/instance/users/${C.id}`).then((r) => [r.json.user.email, r.json.user.noEmail, r.json.user.demo]))

  // ------------------------------------------------------------ what it can't do, and what can't be done to it
  check('it can’t set a picture of its own', [403, 'DEMO'], await asToken(token, 'POST', '/api/users/me/avatar').then((r) => [r.status, r.json?.code]))
  check('…nor a banner', [403, 'DEMO'], await asToken(token, 'POST', '/api/users/me/banner').then((r) => [r.status, r.json?.code]))
  check('…nor a picture in a server', [403, 'DEMO'], await asToken(token, 'POST', `/api/servers/${serverId}/profiles/me/avatar`).then((r) => [r.status, r.json?.code]))
  check('it starts no conversation', [403, 'DEMO'], await asToken(token, 'POST', '/api/dms', { userId: C.id }).then((r) => [r.status, r.json?.code]))
  check('…and nobody starts one with it', [403, 'DEMO'], await http(C.cookie, 'POST', '/api/dms', { userId: mara.id }).then((r) => [r.status, r.json?.code]))
  check('…nor finds it among the people to start one with', false, (await http(C.cookie, 'GET', '/api/dms/people')).json.people.some((p) => p.id === mara.id))
  check('…nor puts it in a group', [403, 'DEMO'], await http(C.cookie, 'POST', '/api/dms/groups', { userIds: [mara.id, A.id] }).then((r) => [r.status, r.json?.code]))
  check('it asks nobody to be friends', [403, 'DEMO'], await asToken(token, 'POST', '/api/friends/requests', { userId: C.id }).then((r) => [r.status, r.json?.code]))
  check('…and nobody asks it', [403, 'DEMO'], await http(C.cookie, 'POST', '/api/friends/requests', { userId: mara.id }).then((r) => [r.status, r.json?.code]))
  check('…its card offers no friend request', false, (await http(C.cookie, 'GET', `/api/friends/with/${mara.id}`)).json.canRequest)
  check('…it’s never suggested', false, (await http(C.cookie, 'GET', '/api/friends/people')).json.people.some((p) => p.id === mara.id))
  check('…it has no friend link', [403, 'DEMO'], await asToken(token, 'GET', '/api/friends/link').then((r) => [r.status, r.json?.code]))
  check('it joins no call', [403, 'DEMO'], await asToken(token, 'POST', `/api/servers/${serverId}/channels/${general}/voice`).then((r) => [r.status, r.json?.code]))
  check('it sets no status', [403, 'DEMO'], await asToken(token, 'PUT', '/api/users/me/status', { status: 'online' }).then((r) => [r.status, r.json?.code]))
  check('…nor a custom one', [403, 'DEMO'], await asToken(token, 'PUT', '/api/users/me/custom-status', { text: 'Hi' }).then((r) => [r.status, r.json?.code]))
  check('it makes no server', [403, 'DEMO'], await asToken(token, 'POST', '/api/servers', { name: 'Puppet Club' }).then((r) => [r.status, r.json?.code]))
  check('…asks for no copy of its data', [403, 'DEMO'], await asToken(token, 'POST', '/api/users/me/export').then((r) => [r.status, r.json?.code]))
  // An invitation to a call comes as a direct message
  const vc = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'scrims', type: 'voice' })).json.channel
  const sid = `PA_demo_${Date.now()}`
  await lkJoined(vc.id, A, sid)
  check('nobody invites it to a call', [403, 'DEMO'], await http(A.cookie, 'POST', `/api/servers/${serverId}/channels/${vc.id}/voice/invite`, { userId: mara.id }).then((r) => [r.status, r.json?.code]))
  await lkLeft(vc.id, A, sid)

  // ------------------------------------------------------------ never signed in to
  const signInDemo = await http(null, 'POST', '/api/auth/sign-in/email', { email: `${mara.id}@demo.invalid`, password: PASSWORD })
  check('signing in with its address fails (no password)', true, signInDemo.status >= 400)
  // A password put in by hand (the same hash as the suite's own accounts'): the session is still refused
  const [{ password: hash }] = await query(`select password from account where user_id = $1 and provider_id = 'credential'`, [A.id])
  await query(`insert into account (id, account_id, provider_id, user_id, password, created_at, updated_at) values ($1, $2, 'credential', $2, $3, now(), now())`, [crypto.randomUUID(), mara.id, hash])
  const signInAnyway = await http(null, 'POST', '/api/auth/sign-in/email', { email: `${mara.id}@demo.invalid`, password: PASSWORD })
  check('…and fails even with a password put in by hand: no session is made for a demo account', [403, 'DEMO', 0],
    [signInAnyway.status, signInAnyway.json?.code, (await query(`select count(*)::int n from session where user_id = $1`, [mara.id]))[0].n])
  await query(`delete from account where user_id = $1`, [mara.id])
  const invite = await fixtureInvite()
  const reserved = await http(null, 'POST', '/api/auth/sign-up/email', { email: `${P}-x-${Date.now()}@demo.invalid`, password: PASSWORD, name: 'Sneaky', inviteCode: invite.code, acceptAbout: true }, await checkAnswer('sign-up'))
  await deleteInvite(invite.id)
  check('nobody signs up with a reserved .invalid address', [400, 'NO_EMAIL'], [reserved.status, reserved.json?.code])
  const asBotAddress = await http(null, 'POST', '/api/auth/sign-up/email', { email: `${P}-y-${Date.now()}@bot.invalid`, password: PASSWORD, name: 'Sneaky', inviteCode: 'nope', acceptAbout: true }, await checkAnswer('sign-up'))
  check('…a bot’s domain neither', [400, 'NO_EMAIL'], [asBotAddress.status, asBotAddress.json?.code])

  // ------------------------------------------------------------ what an Admin can't do to one
  await confirm(A)
  const reset = await http(A.cookie, 'POST', `/api/instance/users/${mara.id}/reset-password`, { method: 'link' })
  check('Reset password is refused while it’s a demo account', [400, 'DEMO'], [reset.status, reset.json?.code])
  const hostRole = (await query(`select id from instance_roles where builtin = 'host'`))[0].id
  const rank = await http(A.cookie, 'PATCH', `/api/instance/users/${mara.id}`, { roleId: hostRole })
  check('it holds no rank', [400, 'DEMO'], [rank.status, rank.json?.code])

  // A forgotten-password request for its address: answered as for an address nobody has, and nothing reaches the Admins
  const asked = await http(null, 'POST', '/api/password-resets/request', { email: `${mara.id}@demo.invalid` }, await checkAnswer('reset'))
  check('a forgotten-password request for its address files nothing', [true, 0],
    [asked.status === 200 || asked.status === 409, (await query(`select count(*)::int n from password_reset_requests where user_id = $1`, [mara.id]))[0].n])
  // One filed before it was a demo account: answering it is refused
  await query(`insert into password_reset_requests (id, user_id) values ($1, $2)`, [crypto.randomUUID(), mara.id])
  const [{ id: requestId }] = await query(`select id from password_reset_requests where user_id = $1`, [mara.id])
  check('…and answering one filed before is refused', [400, 'DEMO'], await http(A.cookie, 'POST', `/api/instance/reset-requests/${requestId}/link`).then((r) => [r.status, r.json?.code]))
  await query(`delete from password_reset_requests where user_id = $1`, [mara.id])

  // ------------------------------------------------------------ a new token, a new name
  await notConfirmed(A)
  check('a new token asks Confirm it’s you first', [403, 'CONFIRM_FIRST'], await http(A.cookie, 'POST', `/api/instance/demo-accounts/${mara.id}/token`).then((r) => [r.status, r.json?.code]))
  await confirm(A)
  const again = await http(A.cookie, 'POST', `/api/instance/demo-accounts/${mara.id}/token`)
  check('a new token, shown once', [201, true], [again.status, again.json?.token?.startsWith('slandr_') && again.json.token !== token])
  await sleep(200)
  check('the old token stops working on the API', 401, (await asToken(token, 'GET', '/api/users/me')).status)
  check('…and its socket is dropped', false, ds.connected)
  token = again.json.token
  check('the new one works', 200, (await asToken(token, 'GET', '/api/users/me')).status)
  check('only someone with Manage users makes a token', 403, (await http(H.cookie, 'POST', `/api/instance/demo-accounts/${mara.id}/token`)).status)
  const renamed = await http(A.cookie, 'PATCH', `/api/instance/demo-accounts/${mara.id}`, { name: 'Mara Lind', bio: null })
  check('its name and About are edited there', [200, 'Mara Lind', null], [renamed.status, renamed.json?.user?.name, renamed.json?.user?.bio])
  check('a token route for an ordinary account is refused', [409, 'NOT_DEMO'], await http(A.cookie, 'POST', `/api/instance/demo-accounts/${C.id}/token`).then((r) => [r.status, r.json?.code]))

  // ------------------------------------------------------------ which accounts can become one
  const realEmail = await http(A.cookie, 'POST', `/api/instance/users/${C.id}/demo`)
  check('an account with an email can’t be made a demo account', [400, 'HAS_EMAIL'], [realEmail.status, realEmail.json?.code])
  const bot = await http(A.cookie, 'POST', '/api/bots', { name: 'Helper Bot' })
  const botDemo = await http(A.cookie, 'POST', `/api/instance/users/${bot.json.bot.id}/demo`)
  check('…nor a bot', [400, 'BOT'], [botDemo.status, botDemo.json?.code])
  await http(A.cookie, 'DELETE', `/api/bots/${bot.json.bot.id}`)

  // ------------------------------------------------------------ turning it back
  const ds2 = await connectToken(token)
  sockets.push(ds2)
  check('only someone with Manage users turns it back', 403, (await http(H.cookie, 'DELETE', `/api/instance/users/${mara.id}/demo`)).status)
  // A password a link left while it was a demo account (as one could before 0.9.19 refused them): it goes with turning back
  await query(`insert into account (id, account_id, provider_id, user_id, password, created_at, updated_at) values ($1, $2, 'credential', $2, $3, now(), now())`, [crypto.randomUUID(), mara.id, hash])
  check('turned back into an ordinary account', 204, (await http(A.cookie, 'DELETE', `/api/instance/users/${mara.id}/demo`)).status)
  check('…with no sign-in account left: it starts with no way to sign in', 0, (await query(`select count(*)::int n from account where user_id = $1`, [mara.id]))[0].n)
  await sleep(200)
  check('its token stops working at once', 401, (await asToken(token, 'GET', '/api/users/me')).status)
  check('…and its socket is dropped', false, ds2.connected)
  check('…and it’s an ordinary account, still with no email', [false, `${mara.id}@demo.invalid`], await query(`select demo_at is not null demo, email from "user" where id = $1`, [mara.id]).then(([r]) => [r.demo, r.email]))
  await confirm(A)
  const resetNow = await http(A.cookie, 'POST', `/api/instance/users/${mara.id}/reset-password`, { method: 'link' })
  check('Reset password works once it’s turned back', [200, true], [resetNow.status, typeof resetNow.json?.url === 'string'])
  // Signed in with that password, then made a demo account again: signed out, nothing left to sign in with, its own pictures gone
  await query(`update "user" set image = '/media/avatars/none/old.webp', avatar_style = 'photo' where id = $1`, [mara.id])
  await query(`update server_members set avatar = '/media/avatars/none/here.webp' where user_id = $1`, [mara.id])
  check('as an ordinary account it wears its own picture again', '/media/avatars/none/old.webp', (await http(C.cookie, 'GET', `/api/users/${mara.id}`)).json.user.image)
  await query(`insert into account (id, account_id, provider_id, user_id, password, created_at, updated_at) values ($1, $2, 'credential', $2, $3, now(), now())`, [crypto.randomUUID(), mara.id, hash])
  const signedIn = await http(null, 'POST', '/api/auth/sign-in/email', { email: `${mara.id}@demo.invalid`, password: PASSWORD })
  check('as an ordinary account it can be signed in to (with a password given)', 200, signedIn.status)
  // A sign-in racing Make a demo account: its session counts for nothing once the account is one
  await query(`update "user" set demo_at = now() where id = $1`, [mara.id])
  check('a session left from before it became one isn’t signed in, on the API or the socket', [401, 'Unauthorized'],
    [(await http(cookieOf(signedIn), 'GET', '/api/users/me')).status, await connect({ cookie: cookieOf(signedIn) }).then((s) => { s.disconnect(); return 'connected' }, (e) => e.message)])
  await query(`update "user" set demo_at = null where id = $1`, [mara.id])
  // As an ordinary account it has a conversation and a group with people here, and owns a bot
  const dmId = (await http(C.cookie, 'POST', '/api/dms', { userId: mara.id })).json.channelId
  const groupId = (await http(C.cookie, 'POST', '/api/dms/groups', { userIds: [mara.id, A.id] })).json.channelId
  const botId = crypto.randomUUID()
  await query(`insert into "user" (id, name, email, email_verified, is_bot, bot_owner_id) values ($1, 'Mara Bot', $2, true, true, $3)`, [botId, `${botId}@bot.invalid`, mara.id])
  check('an account that owns a bot isn’t made a demo account (the bot’s tokens would outlast it)', [409, 'OWNS_BOTS'],
    await http(A.cookie, 'POST', `/api/instance/users/${mara.id}/demo`).then((r) => [r.status, r.json?.code]))
  await query(`delete from "user" where id = $1`, [botId])
  const remade = await http(A.cookie, 'POST', `/api/instance/users/${mara.id}/demo`)
  check('an account with no email is made a demo account again', 204, remade.status)
  check('…signed out everywhere, its password gone', [0, 0], [(await query(`select count(*)::int n from session where user_id = $1`, [mara.id]))[0].n, (await query(`select count(*)::int n from account where user_id = $1`, [mara.id]))[0].n])
  check('…its pictures gone, the account’s and each server’s', [null, [null]],
    [(await query(`select image from "user" where id = $1`, [mara.id]))[0].image, (await query(`select avatar from server_members where user_id = $1`, [mara.id])).map((r) => r.avatar)])
  check('…and it wears the demo picture', DEMO_PICTURE, (await http(C.cookie, 'GET', `/api/users/${mara.id}`)).json.user.image)
  check('…again it twice is a conflict', 409, (await http(A.cookie, 'POST', `/api/instance/users/${mara.id}/demo`)).status)
  check('…out of its group, which goes on without it', [[A.id, C.id].sort(), true],
    [(await query(`select user_id from dm_participants where channel_id = $1`, [groupId])).map((r) => r.user_id).sort(), (await query(`select count(*)::int n from messages where channel_id = $1 and event is not null`, [groupId]))[0].n > 0])
  // The conversation from before stays readable, and takes nothing: neither a message nor a forward
  await emit(cs, 'channel:join', { channelId: dmId })
  const inDm = await emit(cs, 'message:send', { channelId: dmId, content: 'Still there?', nonce: crypto.randomUUID() })
  check('a message into a conversation with it is refused', [false, 'DEMO'], [inDm.success, inDm.code])
  const [{ id: toForward }] = await query(`select id from messages where channel_id = $1 and author_id = $2 order by created_at desc limit 1`, [general, mara.id])
  const forwarded = await http(C.cookie, 'POST', `/api/messages/${toForward}/forward`, { to: [dmId] })
  check('…and so is a forward', 'DEMO', forwarded.json?.results?.[0]?.code)

  // ------------------------------------------------------------ the audit log
  check('each step is in the audit log, under Access', [
    'user.demo-made', 'user.demo-token', 'user.demo-edit', 'user.demo-off', 'user.password-reset', 'user.demo',
  ], (await auditOf(mara.id)).filter((r) => r.category === 'access').map((r) => r.action))

  // ------------------------------------------------------------ deleting one
  check('only a demo account is deleted here', [409, 'NOT_DEMO'], await http(A.cookie, 'DELETE', `/api/instance/demo-accounts/${C.id}`).then((r) => [r.status, r.json?.code]))
  check('only someone with Manage users deletes one', 403, (await http(H.cookie, 'DELETE', `/api/instance/demo-accounts/${mara.id}`)).status)
  check('a demo account is deleted', 204, (await http(A.cookie, 'DELETE', `/api/instance/demo-accounts/${mara.id}`)).status)
  check('…gone, its message kept from "Deleted User"', [0, 1],
    [(await query(`select count(*)::int n from "user" where id = $1`, [mara.id]))[0].n, (await query(`select count(*)::int n from messages where channel_id = $1 and author_id is null and content = 'Scrim night is Friday.'`, [general]))[0].n])
  check('…and that’s audited, with its name', ['Mara Lind'], (await query(`select details->>'name' name from audit_log where action = 'user.demo-deleted' and actor_id = $1`, [A.id])).map((r) => r.name))
} finally {
  for (const s of sockets) s.disconnect()
  if (demoIds.length) {
    await query(`delete from audit_log where target_user_id = any($1)`, [demoIds])
    await query(`delete from "user" where id = any($1) and demo_at is not null or id = any($1) and email like '%@demo.invalid'`, [demoIds])
  }
  for (const u of users) {
    const mine = await http(u.cookie, 'GET', '/api/servers')
    for (const s of mine.json?.servers ?? []) if (s.ownerId === u.id) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
}
await finish()
