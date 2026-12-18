// 0.8.0: bot accounts and tokens. A bot is a user that connects with a
// token instead of signing in; someone with Manage server adds it, and its
// roles there are its limits. 0.9.19: a bot sets its own About by its token.
// 0.10.0 (S7): a bot goes only where its owner allows (the Public switch), and keeps its own count for the day.
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, connect, emit, joinByInvite, sleep, notConfirmed, confirm, setRank, BASE, ORIGIN, PASSWORD, REPO } from './helpers.mjs'

const { io } = createRequire(`${REPO}/apps/client/package.json`)('socket.io-client')
const P = 'it-bots'
await cleanupLeftovers(P)
const users = []
const sockets = []

/** A request as a bot: its token in the Authorization header, no cookie. */
async function asBot(token, method, path, body) {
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

/** A bot's socket: the token in the handshake's auth. */
const connectBot = (token) =>
  new Promise((resolve, reject) => {
    const s = io(BASE, { auth: { token }, extraHeaders: { Origin: ORIGIN }, transports: ['websocket'], reconnection: false, forceNew: true })
    s.received = { messages: [] }
    s.on('message:new', (m) => s.received.messages.push(m))
    s.on('connect', () => resolve(s))
    s.on('connect_error', (e) => reject(new Error(e.message)))
  })
const send = (socket, channelId, content) => emit(socket, 'message:send', { channelId, content, nonce: crypto.randomUUID() })

const [{ bots_per_account: limitBefore }] = await query(`select bots_per_account from instance_settings where id = 1`)
try {
  const A = await signUp(P, 'a', 'Ava Owner')
  const B = await signUp(P, 'b', 'Ben Other')
  const C = await signUp(P, 'c', 'Cy Member', { host: false })
  users.push(A, B, C)
  const created = (await http(A.cookie, 'POST', '/api/servers', { name: 'Bot Land' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  await joinByInvite(A, serverId, C)

  // ------------------------------------------------------------ making a bot
  check('the instance says how many bots an account may make', 5, (await http(null, 'GET', '/api/instance')).json.instance.botsPerAccount)
  const made = await http(A.cookie, 'POST', '/api/bots', { name: 'Helper Bot', bio: 'Helps out.' })
  // bit: instance MAKE_BOTS granted
  check('a bot is made with its first token', [201, true, 1], [made.status, made.json?.token?.startsWith('slandr_'), made.json?.bot?.tokens?.length])
  const bot = made.json.bot
  const token1 = made.json.token
  check('the token is 40 characters after the prefix, shown once', 47, token1.length)
  check('only a hash and a prefix are kept', [true, token1.slice(0, 13)], await query(`select hash, prefix from bot_tokens where bot_id = $1`, [bot.id]).then(([r]) => [r.hash !== token1 && r.hash.length === 64, r.prefix]))
  check('a bot is a user with a made-up address, nothing to confirm, the User role', [true, `${bot.id}@bot.invalid`, true, A.id],
    await query(`select is_bot, email, email_verified, bot_owner_id from "user" where id = $1`, [bot.id]).then(([r]) => [r.is_bot, r.email, r.email_verified, r.bot_owner_id]))
  check('a name that\'s too short is refused', 400, (await http(A.cookie, 'POST', '/api/bots', { name: 'x' })).status)
  const mine = (await http(A.cookie, 'GET', '/api/bots/mine')).json
  check('your bots, with an add link and the limit', [1, `${ORIGIN}/bots/${bot.id}`, 5, 0], [mine.bots.length, mine.bots[0].addLink, mine.limit, mine.bots[0].servers])
  check('someone else sees no bots of yours', 0, (await http(B.cookie, 'GET', '/api/bots/mine')).json.bots.length)

  // ------------------------------------------------------------ Make bots (0.9.0)
  check('the seeded Host and Admin roles hold Make bots; Users don\'t', { admin: true, host: true, user: false },
    Object.fromEntries((await query(`select builtin, (permissions & 131072) <> 0 held from instance_roles where builtin is not null order by builtin`)).map((r) => [r.builtin, r.held])))
  check('your page says whether you may make bots', true, mine.allowed)
  const asUser = await http(C.cookie, 'GET', '/api/bots/mine')
  check('…and a User\'s says not', [200, false], [asUser.status, asUser.json?.allowed])
  const refused = await http(C.cookie, 'POST', '/api/bots', { name: 'User Bot' })
  // bit: instance MAKE_BOTS refused
  check('a User can\'t make one', [403, 'MAKE_BOTS'], [refused.status, refused.json?.code])
  check('…and no bot was made', 0, (await query(`select count(*)::int n from "user" where bot_owner_id = $1`, [C.id]))[0].n)

  await query(`update instance_settings set bots_per_account = 1 where id = 1`)
  const over = await http(A.cookie, 'POST', '/api/bots', { name: 'One Too Many' })
  check('the instance\'s limit per account', [403, 'BOT_LIMIT'], [over.status, over.json?.code])
  await query(`update instance_settings set bots_per_account = 0 where id = 1`)
  check('…and 0 means nobody makes new ones', "This instance doesn't let people make bots.", (await http(B.cookie, 'POST', '/api/bots', { name: 'Nope Bot' })).json?.message)
  await query(`update instance_settings set bots_per_account = $1 where id = 1`, [limitBefore])

  // ------------------------------------------------------------ Confirm it's you first (0.9.18)
  // A bot's token outlives signing out everywhere and a new password: a session that hasn't proved it's you in the
  // last 5 minutes (a borrowed one) makes no bot and no token, and adds no bot to a server.
  await notConfirmed(A)
  const late = await http(A.cookie, 'POST', '/api/bots', { name: 'Borrowed Bot' })
  check('making a bot asks Confirm it’s you first, saying what to ask for', [403, 'CONFIRM_FIRST', true, false], [late.status, late.json?.code, late.json?.hasPassword, late.json?.twoFactor])
  check('…and no bot was made', 0, (await query(`select count(*)::int n from "user" where bot_owner_id = $1 and name = 'Borrowed Bot'`, [A.id]))[0].n)
  const lateToken = await http(A.cookie, 'POST', `/api/bots/${bot.id}/tokens`)
  check('…so does another token for a bot', [403, 'CONFIRM_FIRST', 1], [lateToken.status, lateToken.json?.code, (await query(`select count(*)::int n from bot_tokens where bot_id = $1`, [bot.id]))[0].n])
  const lateAdd = await http(A.cookie, 'POST', `/api/servers/${serverId}/bots`, { botId: bot.id })
  check('…and adding a bot to a server', [403, 'CONFIRM_FIRST', 0], [lateAdd.status, lateAdd.json?.code, (await query(`select count(*)::int n from server_members where user_id = $1`, [bot.id]))[0].n])
  check('(confirmed, with the password)', 204, (await confirm(A)).status)

  // ------------------------------------------------------------ the token gets in
  check('a bot token works on the API', [200, []], await asBot(token1, 'GET', '/api/servers').then((r) => [r.status, r.json?.servers]))
  check('a made-up token doesn\'t', 401, (await asBot('slandr_' + 'x'.repeat(40), 'GET', '/api/servers')).status)
  check('neither does one that isn\'t a token at all', 401, (await asBot('nonsense', 'GET', '/api/servers')).status)
  check('the bot can\'t sign in with a password', 401, (await http(null, 'POST', '/api/auth/sign-in/email', { email: `${bot.id}@bot.invalid`, password: PASSWORD })).status)
  check('a bot can\'t make servers', [403, 'BOT'], await asBot(token1, 'POST', '/api/servers', { name: 'Bot Server' }).then((r) => [r.status, r.json?.code]))
  check('…or bots', 403, (await asBot(token1, 'POST', '/api/bots', { name: 'Bot of Bot' })).status)
  check('…or ask to be friends', 403, (await asBot(token1, 'POST', '/api/friends/requests', { userId: A.id })).status)
  // Its own About (0.9.19): a bot sets it by its token (what it reads, say); a person can't use this
  const aboutBefore = (await asBot(token1, 'GET', '/api/bots/me/about')).json?.bio ?? null
  check('a bot sets its own About by its token, and its card says it', [200, 'Answers with Claude, by Anthropic.', 'Answers with Claude, by Anthropic.'],
    [(await asBot(token1, 'PUT', '/api/bots/me/about', { bio: 'Answers with Claude, by Anthropic.' })).status, (await asBot(token1, 'GET', '/api/bots/me/about')).json?.bio, (await query(`select bio from "user" where id = $1`, [bot.id]))[0]?.bio])
  check('…in the audit log as the bot, with what it was', [1, 'Answers with Claude, by Anthropic.'],
    await query(`select details from audit_log where actor_id = $1 and action = 'bot.about'`, [bot.id]).then((r) => [r.length, r[0]?.details?.bio]))
  check('…no longer than anyone\'s', 400, (await asBot(token1, 'PUT', '/api/bots/me/about', { bio: 'x'.repeat(191) })).status)
  check('…and a person can\'t use it for theirs', [403, 403], [(await http(A.cookie, 'PUT', '/api/bots/me/about', { bio: 'Me.' })).status, (await http(A.cookie, 'GET', '/api/bots/me/about')).status])
  await asBot(token1, 'PUT', '/api/bots/me/about', { bio: aboutBefore })
  check('…and nobody asks it', [403, 'BOT'], await http(C.cookie, 'POST', '/api/friends/requests', { userId: bot.id }).then((r) => [r.status, r.json?.code]))
  const code = (await http(A.cookie, 'POST', `/api/servers/${serverId}/invites`, {})).json.invite.code
  check('…or accept an invite: it\'s added, not invited', 403, (await asBot(token1, 'POST', `/api/invites/${code}/accept`)).status)
  check('…or ask for its data', 403, (await asBot(token1, 'POST', '/api/users/me/export')).status)

  // ------------------------------------------------------------ adding it to a server
  check('adding a bot takes Manage server', [404, 403], [
    (await http(B.cookie, 'POST', `/api/servers/${serverId}/bots`, { botId: bot.id })).status,
    (await http(C.cookie, 'POST', `/api/servers/${serverId}/bots`, { botId: bot.id })).status,
  ])
  check('an unknown bot', 404, (await http(A.cookie, 'POST', `/api/servers/${serverId}/bots`, { botId: C.id })).status)
  const aSocket = await connect(A)
  sockets.push(aSocket)
  const joined = []
  aSocket.on('member:joined', (e) => joined.push(e))
  const added = await http(A.cookie, 'POST', `/api/servers/${serverId}/bots`, { botId: bot.id })
  check('the Master adds it', 201, added.status)
  check('…twice is a conflict', 409, (await http(A.cookie, 'POST', `/api/servers/${serverId}/bots`, { botId: bot.id })).status)
  await sleep(300)
  check('the members hear it joined, tagged as a bot', [bot.id, true], [joined[0]?.member.id, joined[0]?.member.bot])
  const inServer = (await http(A.cookie, 'GET', `/api/servers/${serverId}/bots`)).json.bots
  check('the server\'s bots: who made it, no roles yet', [1, 'Ava Owner', []], [inServer.length, inServer[0].owner.name, inServer[0].roleIds])
  check('listing them takes Manage server too', 403, (await http(C.cookie, 'GET', `/api/servers/${serverId}/bots`)).status)
  const members = (await http(C.cookie, 'GET', `/api/servers/${serverId}/members`)).json.members
  check('the member list marks it as a bot', [true, false], [members.find((m) => m.id === bot.id)?.bot, members.find((m) => m.id === C.id)?.bot])
  check('the bot\'s card says who made it and where it is', [true, 'Ava Owner', 1, ['Bot Land']],
    await http(C.cookie, 'GET', `/api/bots/${bot.id}`).then((r) => [r.status === 200, r.json.bot.owner.name, r.json.bot.servers, r.json.bot.inServers.map((s) => s.name)]))
  // ------------------------------------------------------------ the Public switch (0.10.0, S7)
  const found = async (who) => (await http(who.cookie, 'GET', '/api/bots/search?q=helper')).json.bots.map((b) => b.name)
  const cardOf = async (who) => (await http(who.cookie, 'GET', `/api/bots/${bot.id}`)).json.bot
  const bens = (await http(B.cookie, 'POST', '/api/servers', { name: 'Ben Land' })).json.server
  const addToBens = () => http(B.cookie, 'POST', `/api/servers/${bens.id}/bots`, { botId: bot.id })
  check('a new bot isn\'t public', false, (await http(A.cookie, 'GET', '/api/bots/mine')).json.bots.find((b) => b.id === bot.id).public)
  const strangerAdds = await addToBens()
  check('someone else can\'t add it to their own server by its id', [403, 'BOT_NOT_PUBLIC', 'Only whoever made Helper Bot can add it to a server: it isn’t public.'], [strangerAdds.status, strangerAdds.json?.code, strangerAdds.json?.message])
  check('…nor do they find it by its name', [], await found(B))
  check('…and its card says so', [false, false], await cardOf(B).then((c) => [c.public, c.addable]))
  check('its owner finds it, and may add it', [['Helper Bot'], true], [await found(A), (await cardOf(A)).addable])
  check('someone else can\'t make it public', 404, (await http(B.cookie, 'PATCH', `/api/bots/${bot.id}`, { public: true })).status)
  check('…and "public" must be yes or no', 400, (await http(A.cookie, 'PATCH', `/api/bots/${bot.id}`, { public: 'yes' })).status)
  await setRank(B.id, 'admin')
  check('an instance Admin finds it and may add it', [['Helper Bot'], true], [await found(B), (await cardOf(B)).addable])
  check('…and adds it', 201, (await addToBens()).status)
  await http(B.cookie, 'DELETE', `/api/servers/${bens.id}/bots/${bot.id}`)
  await setRank(B.id, 'host')
  check('(back to a Host, it\'s refused again)', 403, (await addToBens()).status)
  const madePublic = await http(A.cookie, 'PATCH', `/api/bots/${bot.id}`, { public: true })
  check('its owner makes it public', [200, true], [madePublic.status, madePublic.json?.bot?.public])
  check('…and now anyone who manages a server may add it', [['Helper Bot'], true, true], [await found(B), (await cardOf(B)).public, (await cardOf(B)).addable])
  check('…and does', 201, (await addToBens()).status)
  await http(A.cookie, 'PATCH', `/api/bots/${bot.id}`, { public: false })
  check('turned off, servers it\'s in keep it', ['Ben Land'], await http(B.cookie, 'GET', `/api/bots/${bot.id}`).then((r) => r.json.bot.inServers.map((s) => s.name)))
  await http(B.cookie, 'DELETE', `/api/servers/${bens.id}/bots/${bot.id}`)
  await http(A.cookie, 'PATCH', `/api/bots/${bot.id}`, { public: true })

  // ------------------------------------------------------------ a bot's own count for the day (0.10.0, S7)
  const usage = (token, body) => asBot(token, 'POST', '/api/bots/me/usage', body)
  const counter = (await http(A.cookie, 'POST', '/api/bots', { name: 'Counting Bot' })).json
  check('a bot counts its day: one, two, then the cap', [[true, 1], [true, 2], [false, undefined]],
    [await usage(counter.token, { cap: 2 }), await usage(counter.token, { cap: 2 }), await usage(counter.token, { cap: 2 })].map((r) => [r.json.ok, r.json.used]))
  check('…kept in the database, not memory', 2, (await query(`select n from bot_usage where bot_id = $1`, [counter.bot.id]))[0]?.n)
  check('…a higher cap lets it go on', [true, 3], await usage(counter.token, { cap: 5 }).then((r) => [r.json.ok, r.json.used]))
  check('a person has no such count', 403, (await http(A.cookie, 'POST', '/api/bots/me/usage', { cap: 5 })).status)
  check('a cap has to be a whole number from 1', [400, 400, 400], [(await usage(counter.token, { cap: 0 })).status, (await usage(counter.token, { cap: 1.5 })).status, (await usage(counter.token, {})).status])
  const burst = await Promise.all(Array.from({ length: 20 }, () => usage(counter.token, { cap: 8 })))
  check('asked twenty at once, it stops exactly at the cap', [5, 8], [burst.filter((r) => r.json.ok).length, (await query(`select n from bot_usage where bot_id = $1 and day = (now() at time zone 'utc')::date`, [counter.bot.id]))[0]?.n])
  await query(`insert into bot_usage (bot_id, day, n) values ($1, (now() at time zone 'utc')::date - 1, 7), ($1, (now() at time zone 'utc')::date - 2, 9)`, [counter.bot.id])
  await usage(counter.token, { cap: 100 })
  check('days before yesterday go as it counts', 2, (await query(`select count(*)::int as n from bot_usage where bot_id = $1`, [counter.bot.id]))[0].n)
  await http(A.cookie, 'DELETE', `/api/bots/${counter.bot.id}`)
  check('…and a bot deleted takes its count with it', 0, (await query(`select count(*)::int as n from bot_usage where bot_id = $1`, [counter.bot.id]))[0].n)

  check('bots can be found by name', ['Helper Bot'], (await http(B.cookie, 'GET', '/api/bots/search?q=helper')).json.bots.map((b) => b.name))
  check('the bot now sees the server', ['Bot Land'], (await asBot(token1, 'GET', '/api/servers')).json.servers.map((s) => s.name))
  check('the bot\'s onboarding steps are done', true, await query(`select onboarded_at from server_members where user_id = $1 and server_id = $2`, [bot.id, serverId]).then(([r]) => !!r.onboarded_at))

  // ------------------------------------------------------------ the bot talks
  const botSocket = await connectBot(token1)
  sockets.push(botSocket)
  check('a bot connects with its token', true, botSocket.connected)
  check('a bad token can\'t connect', 'Unauthorized', await connectBot('slandr_' + 'y'.repeat(40)).then(() => 'connected', (e) => e.message))

  // ------------------------------------------------------------ what a bot hears about its servers (PublicEvents)
  const told = { changed: [], deleted: [] }
  botSocket.on('channels:changed', (e) => told.changed.push(e))
  const hush = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'bot-room', type: 'text', isPrivate: true })).json.channel
  told.changed.length = 0
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/channels/${hush.id}/access`, { kind: 'user', subjectId: bot.id })
  await sleep(300)
  check('a bot hears channels:changed when a private channel opens to it', { serverId }, told.changed.at(-1))
  check('…and can then see that channel', true, (await asBot(token1, 'GET', `/api/servers/${serverId}/channels`)).json.channels.some((c) => c.id === hush.id))
  const brief = (await http(B.cookie, 'POST', '/api/servers', { name: 'Brief Land' })).json.server
  await http(B.cookie, 'POST', `/api/servers/${brief.id}/bots`, { botId: bot.id })
  const briefSocket = await connectBot(token1)
  sockets.push(briefSocket)
  briefSocket.on('server:deleted', (e) => told.deleted.push(e))
  await http(B.cookie, 'DELETE', `/api/servers/${brief.id}`)
  await sleep(300)
  check('…and server:deleted when a server it is in goes', { serverId: brief.id }, told.deleted.at(-1))
  briefSocket.disconnect()
  await emit(aSocket, 'channel:join', { channelId: general })
  await emit(botSocket, 'channel:join', { channelId: general })
  const sent = await send(botSocket, general, 'Hello from the bot')
  check('it posts where its roles allow', true, sent.success)
  await sleep(300)
  const heard = aSocket.received.messages.find((m) => m.id === sent.messageId)
  check('the author arrives tagged as a bot', ['Helper Bot', true], [heard?.author.name, heard?.author.bot])
  const history = (await asBot(token1, 'GET', `/api/servers/${serverId}/channels/${general}/messages?limit=5`)).json
  check('it reads history over the API', true, history.messages.some((m) => m.id === sent.messageId && m.author.bot))
  check('the bot\'s own card over the API', [200, true], await asBot(token1, 'GET', `/api/users/${bot.id}`).then((r) => [r.status, r.json?.user?.bot]))

  // A server whose rules must be accepted: the bot isn't held up.
  check('the server asks everyone to accept its rules', 200, (await http(A.cookie, 'PUT', `/api/servers/${serverId}/onboarding`, { rules: 'Be kind.', rulesRequired: true })).status)
  check('…which don\'t hold a bot up', true, (await send(botSocket, general, 'Still here')).success)

  // Server roles: given on adding, only ones below yours.
  const role = (await http(A.cookie, 'POST', `/api/servers/${serverId}/roles`, { name: 'Helpers', permissions: '0' })).json.role
  await http(A.cookie, 'DELETE', `/api/servers/${serverId}/bots/${bot.id}`)
  await sleep(200)
  check('removed: the server is gone for it', [], (await asBot(token1, 'GET', '/api/servers')).json.servers)
  check('a role that\'s gone', 404, (await http(A.cookie, 'POST', `/api/servers/${serverId}/bots`, { botId: bot.id, roleIds: [crypto.randomUUID()] })).status)
  check('added with a role', 201, (await http(A.cookie, 'POST', `/api/servers/${serverId}/bots`, { botId: bot.id, roleIds: [role.id] })).status)
  check('…which it holds', [role.id], (await http(A.cookie, 'GET', `/api/servers/${serverId}/bots`)).json.bots[0].roleIds)

  // ------------------------------------------------------------ DMs: it answers, it doesn't start
  check('a bot doesn\'t message people first', [403, 'BOT'], await asBot(token1, 'POST', '/api/dms', { userId: C.id }).then((r) => [r.status, r.json?.code]))
  const dm = await http(C.cookie, 'POST', '/api/dms', { userId: bot.id })
  check('a person who shares a server can message it', 201, dm.status)
  check('…and then the bot can open that conversation', dm.json.channelId, (await asBot(token1, 'POST', '/api/dms', { userId: C.id })).json?.channelId)
  check('the conversation lists the bot as one', true, (await http(C.cookie, 'GET', '/api/dms')).json.conversations?.find((c) => c.person?.id === bot.id)?.person?.bot)

  // ------------------------------------------------------------ the owner edits it
  check('its owner renames it', 'Helper Two', (await http(A.cookie, 'PATCH', `/api/bots/${bot.id}`, { name: 'Helper Two', bio: null })).json?.bot?.name)
  check('nobody else can', 404, (await http(B.cookie, 'PATCH', `/api/bots/${bot.id}`, { name: 'Mine Now' })).status)
  check('the Users page can\'t change a bot\'s rank', 400, (await (async () => {
    await query(`update "user" set role = 'creator' where id = $1`, [A.id])
    const [hostRole] = await query(`select id from instance_roles where builtin = 'host'`)
    const res = await http(A.cookie, 'PATCH', `/api/instance/users/${bot.id}`, { roleId: hostRole.id })
    await query(`update "user" set role = 'member' where id = $1`, [A.id])
    return res
  })()).status)
  check('ownership can\'t go to a bot', 400, (await http(A.cookie, 'POST', `/api/servers/${serverId}/transfer`, { toUserId: bot.id, phrase: 'x', password: PASSWORD })).status)

  // ------------------------------------------------------------ tokens
  const second = await http(A.cookie, 'POST', `/api/bots/${bot.id}/tokens`)
  check('another token', [201, true], [second.status, second.json?.token?.startsWith('slandr_')])
  check('both work', [200, 200], [(await asBot(token1, 'GET', '/api/servers')).status, (await asBot(second.json.token, 'GET', '/api/servers')).status])
  const dropped = new Promise((r) => botSocket.once('disconnect', () => r('dropped')))
  check('revoking the first', 204, (await http(A.cookie, 'DELETE', `/api/bots/${bot.id}/tokens/${made.json.tokenId}`)).status)
  check('…shuts its door', 401, (await asBot(token1, 'GET', '/api/servers')).status)
  check('…and drops its live connection', 'dropped', await Promise.race([dropped, sleep(3000).then(() => 'still connected')]))
  check('the other token still works', 200, (await asBot(second.json.token, 'GET', '/api/servers')).status)
  check('revoking twice', 404, (await http(A.cookie, 'DELETE', `/api/bots/${bot.id}/tokens/${made.json.tokenId}`)).status)
  check('the owner\'s list shows one token now, by its prefix', [second.json.prefix], (await http(A.cookie, 'GET', '/api/bots/mine')).json.bots[0].tokens.map((t) => t.prefix))
  // bot.add was the add to Brief Land, a server's own entry: it went with the server (0.10.0, F7, W11-11)
  check('it\'s in the audit log (its owner\'s doings; its own About is the bot\'s, above)', ['bot.create', 'bot.token', 'bot.token-revoke'],
    await query(`select action from audit_log where target_user_id = $1 and action like 'bot.%' and action <> 'bot.about' and server_id is null order by created_at`, [bot.id]).then((rows) => rows.map((r) => r.action)))
  check('…and so is adding it to the server', ['bot.add', 'bot.remove', 'bot.add'],
    await query(`select action from audit_log where target_user_id = $1 and server_id = $2 and action like 'bot.%' order by created_at`, [bot.id, serverId]).then((rows) => rows.map((r) => r.action)))
  await http(B.cookie, 'DELETE', `/api/servers/${bens.id}`) // (after those two: a server's deletion leaves its audit rows with no server)

  // ------------------------------------------------------------ the owner goes away, and comes back
  const other = (await http(B.cookie, 'POST', '/api/bots', { name: 'Ben Bot' })).json
  await http(B.cookie, 'PATCH', `/api/bots/${other.bot.id}`, { public: true })
  await http(A.cookie, 'POST', `/api/servers/${serverId}/bots`, { botId: other.bot.id })
  check('Ben\'s bot is in', 200, (await asBot(other.token, 'GET', `/api/servers/${serverId}`)).status)
  await http(B.cookie, 'POST', '/api/users/me/deactivate', { password: PASSWORD })
  check('deactivating its owner deactivates it', [403, true], [(await asBot(other.token, 'GET', '/api/servers')).status, await query(`select deactivated_at from "user" where id = $1`, [other.bot.id]).then(([r]) => !!r.deactivated_at)])
  check('…and it leaves the member list', false, (await http(A.cookie, 'GET', `/api/servers/${serverId}/members`)).json.members.some((m) => m.id === other.bot.id))
  const back = await http(null, 'POST', '/api/auth/sign-in/email', { email: B.email, password: PASSWORD })
  B.cookie = back.setCookie.map((c) => c.split(';')[0]).join('; ')
  await http(B.cookie, 'POST', '/api/users/me/reactivate')
  check('reactivating brings it back', 200, (await asBot(other.token, 'GET', '/api/servers')).status)

  // ------------------------------------------------------------ gone
  const theirs = sent.messageId
  check('its owner deletes it', 204, (await http(A.cookie, 'DELETE', `/api/bots/${bot.id}`)).status)
  check('gone: the account, its tokens and its membership', [0, 0, 0], [
    (await query(`select count(*)::int as n from "user" where id = $1`, [bot.id]))[0].n,
    (await query(`select count(*)::int as n from bot_tokens where bot_id = $1`, [bot.id]))[0].n,
    (await query(`select count(*)::int as n from server_members where user_id = $1`, [bot.id]))[0].n,
  ])
  check('its messages stay, from a deleted account', null, (await http(A.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages?limit=20`)).json.messages.find((m) => m.id === theirs)?.author)
  check('its token is dead', 401, (await asBot(second.json.token, 'GET', '/api/servers')).status)
  await deleteAccount(B)
  users.splice(users.indexOf(B), 1)
  check('deleting the owner\'s account deletes their bots', 0, (await query(`select count(*)::int as n from "user" where id = $1`, [other.bot.id]))[0].n)

  await http(A.cookie, 'DELETE', `/api/servers/${serverId}`)
} finally {
  await query(`update instance_settings set bots_per_account = $1 where id = 1`, [limitBefore])
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
  await finish()
}
