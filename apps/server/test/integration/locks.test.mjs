// Settings locked by an instance Admin (0.9.0): a lock sets a server's
// setting and keeps Server settings from changing it, for one server or as
// the default for every server; a locked permission is withheld from every
// role and the Master; the Master is told; it's all audited.
import { createRequire } from 'node:module'
import { BASE, ORIGIN, REPO, check, cleanupLeftovers, connect, deleteAccount, emit, envVar, finish, http, joinByInvite, lkJoined, lkLeft, query, setRank, signUp, sleep } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const P = 'it-locks'
await cleanupLeftovers(P)
const A = await signUp(P, 'admin', 'Ada Admin'), O = await signUp(P, 'owner', 'Theo Owner'), M = await signUp(P, 'm', 'Mara Manager', { host: false }), U = await signUp(P, 'u', 'Umar', { host: false })
const users = [A, O, M, U]
await setRank(A.id, 'admin')
const CREATE_INVITE = 1n << 16n, VIDEO = 1n << 20n, ATTACH = 1n << 4n, MANAGE_SERVER = 1n << 12n
const bit = (perms, b) => (BigInt(perms) & b) !== 0n
await query(`delete from setting_locks where server_id is null`)

try {
  const a = (await http(O.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json, b = (await http(O.cookie, 'POST', '/api/servers', { name: 'Annex' })).json
  const S = a.server.id, S2 = b.server.id
  await joinByInvite(O, S, M, U)
  const roles = (await http(O.cookie, 'GET', `/api/servers/${S}/roles`)).json.roles
  const everyone = roles.find((r) => r.isEveryone)
  const managers = (await http(O.cookie, 'POST', `/api/servers/${S}/roles`, { name: 'Managers', permissions: (MANAGE_SERVER | CREATE_INVITE | VIDEO | ATTACH).toString() })).json.role
  await http(O.cookie, 'PUT', `/api/servers/${S}/roles/${managers.id}/members/${M.id}`)
  const me = async (who, serverId = S) => (await http(who.cookie, 'GET', `/api/servers/${serverId}/me`)).json
  const lock = (body) => http(A.cookie, 'PUT', '/api/instance/locks', body)
  const unlock = (key, serverId) => http(A.cookie, 'DELETE', `/api/instance/locks/${key}${serverId ? `?serverId=${serverId}` : ''}`)

  // ------------------------------------------------------------ who may
  // bit: instance LOCK_SETTINGS refused
  check('locking needs Lock server settings', 403, (await http(O.cookie, 'PUT', '/api/instance/locks', { serverId: S, key: 'name', value: { name: 'x' } })).status)
  check('the seeded Admin role holds it', 262144, (await query(`select permissions & 262144 p from instance_roles where builtin = 'admin'`))[0].p)
  check('a lock needs a known key and a value of its shape', [400, 400, 404], [(await lock({ serverId: S, key: 'size', value: {} })).status, (await lock({ serverId: S, key: 'invites', value: { who: 'friends' } })).status, (await lock({ serverId: '00000000-0000-0000-0000-000000000000', key: 'icon', value: {} })).status])
  check('nothing locked yet', {}, (await me(O)).locks)

  // ------------------------------------------------------------ the name and icon
  const named = await lock({ serverId: S, key: 'name', value: { name: 'The Workshop' }, reason: 'Named by the instance' })
  // bit: instance LOCK_SETTINGS granted
  check('an Admin locks the name: the server is renamed at once', [200, 'The Workshop'], [named.status, (await query(`select name from servers where id = $1`, [S]))[0].name])
  check('…the lock shows in the server\'s access, with the reason', ['server', 'Named by the instance', 'Ada Admin'], await me(M).then((m) => [m.locks.name?.scope, m.locks.name?.reason, m.locks.name?.lockedBy?.name]))
  const rename = await http(O.cookie, 'PATCH', `/api/servers/${S}`, { name: 'Mine Again' })
  check('…and Server settings can\'t change it', [409, 'LOCKED', "The server's name is locked by an instance Admin: Named by the instance."], [rename.status, rename.json.code, rename.json.message])
  check('…the description still can', 200, (await http(O.cookie, 'PATCH', `/api/servers/${S}`, { description: 'Still ours' })).status)
  check('the Master was told', 1, (await query(`select count(*)::int n from user_notices where user_id = $1 and kind = 'settings-locked'`, [O.id]))[0].n)
  check('audited on the instance and in the server', ['instance.lock', 'lock.set'], [
    (await query(`select action from audit_log where action = 'instance.lock' order by created_at desc limit 1`))[0]?.action,
    (await query(`select action from audit_log where server_id = $1 and action = 'lock.set' order by created_at desc limit 1`, [S]))[0]?.action])
  await lock({ serverId: S, key: 'icon', value: {} })
  check('a locked icon refuses a made one', 409, (await http(O.cookie, 'PATCH', `/api/servers/${S}`, { iconColor: 'plum', iconLabel: 'W' })).status)

  // ------------------------------------------------------------ invites
  check('before: a member with Create invites makes one that never expires', 201, (await http(M.cookie, 'POST', `/api/servers/${S}/invites`, { expiresInHours: null })).status)
  await lock({ serverId: S, key: 'invites', value: { who: 'managers', maxHours: 24 } })
  check('locked to managers: the role keeps its bit', true, bit((await query(`select permissions from roles where id = $1`, [managers.id]))[0].permissions, CREATE_INVITE))
  check('…a manager holds Create invites, the Master too; a plain member never, whatever @everyone says', [true, true, false], [bit((await me(M)).permissions, CREATE_INVITE), bit((await me(O)).permissions, CREATE_INVITE), bit((await me(U)).permissions, CREATE_INVITE)])
  // bit: server CREATE_INVITE refused
  check('…so a plain member can\'t make one', 403, (await http(U.cookie, 'POST', `/api/servers/${S}/invites`, { expiresInHours: 24 })).status)
  check('an invite lasts at most a day now', [409, 201], [(await http(O.cookie, 'POST', `/api/servers/${S}/invites`, { expiresInHours: null })).status, (await http(O.cookie, 'POST', `/api/servers/${S}/invites`, { expiresInHours: 24 })).status])
  await lock({ serverId: S, key: 'invites', value: { who: 'nobody', maxHours: null } })
  check('locked to nobody: not even the Master, and the role lost the bit', [false, 409, false], [bit((await me(O)).permissions, CREATE_INVITE), (await http(O.cookie, 'POST', `/api/servers/${S}/invites`, { expiresInHours: 24 })).status, bit((await query(`select permissions from roles where id = $1`, [managers.id]))[0].permissions, CREATE_INVITE)])
  check('…and no role may be given it back', [409, 'LOCKED'], await http(O.cookie, 'PATCH', `/api/servers/${S}/roles/${everyone.id}`, { permissions: (BigInt(everyone.permissions) | CREATE_INVITE).toString() }).then((r) => [r.status, r.json.code]))
  check('…nor a new role', 409, (await http(O.cookie, 'POST', `/api/servers/${S}/roles`, { name: 'Inviters', permissions: CREATE_INVITE.toString() })).status)

  // ------------------------------------------------------------ video
  const hangout = (await http(O.cookie, 'POST', `/api/servers/${S}/channels`, { name: 'hangout', type: 'voice' })).json.channel
  await lock({ serverId: S, key: 'video', value: { cameras: false, memberLimitMax: 4 } })
  check('no cameras: Video withheld from the role and the Master', [false, false, false], [bit((await query(`select permissions from roles where id = $1`, [managers.id]))[0].permissions, VIDEO), bit((await me(M)).permissions, VIDEO), bit((await me(O)).permissions, VIDEO)])
  check('…the voice channel was capped', 4, (await query(`select member_limit from channels where id = $1`, [hangout.id]))[0].member_limit)
  check('…and can\'t go over, or to no limit', [409, 409, 200], [(await http(O.cookie, 'PATCH', `/api/servers/${S}/channels/${hangout.id}`, { memberLimit: 5 })).status, (await http(O.cookie, 'PATCH', `/api/servers/${S}/channels/${hangout.id}`, { memberLimit: null })).status, (await http(O.cookie, 'PATCH', `/api/servers/${S}/channels/${hangout.id}`, { memberLimit: 3 })).status])
  check('…a new voice channel needs a limit within it', [409, 201], [(await http(O.cookie, 'POST', `/api/servers/${S}/channels`, { name: 'studio', type: 'voice' })).status, (await http(O.cookie, 'POST', `/api/servers/${S}/channels`, { name: 'studio', type: 'voice', memberLimit: 2 })).status])

  // ------------------------------------------------------------ files and onboarding
  await lock({ serverId: S, key: 'files', value: { attachments: false, linkPreviews: false } })
  check('no files: Attach files withheld', [false, false], [bit((await me(M)).permissions, ATTACH), bit((await me(O)).permissions, ATTACH)])
  // A withheld bit is no one's (0.9.21): before, Administrator gave it back, to the Master and to an Administrator role
  const ADMINISTRATOR = 1n << 15n
  const admins = (await http(O.cookie, 'POST', `/api/servers/${S}/roles`, { name: 'Admins', permissions: ADMINISTRATOR.toString() })).json.role
  await http(O.cookie, 'PUT', `/api/servers/${S}/roles/${admins.id}/members/${M.id}`)
  const attach = (who) => { const f = new FormData(); f.append('file', new Blob([Buffer.from('a plan')], { type: 'text/plain' }), 'plan.txt'); return fetch(`${BASE}/api/attachments?channelId=${a.defaultChannelId}`, { method: 'POST', body: f, headers: { cookie: who.cookie, origin: ORIGIN } }).then((r) => r.status) }
  check('…not even for the Master or an Administrator role: no upload', [403, 403], [await attach(O), await attach(M)])
  const callAs = async (who) => (await http(who.cookie, 'POST', `/api/servers/${S}/channels/${hangout.id}/voice`, {})).json?.canVideo
  check('…and no cameras for them either (Voice and video)', [false, false], [await callAs(O), await callAs(M)])
  // …nor a page's files, which ask Edit pages, not Attach files (0.9.21: the Files lock never stopped them)
  const handbook = (await http(O.cookie, 'POST', `/api/servers/${S}/channels`, { name: 'handbook', type: 'pages' })).json.channel.id
  const guide = (await http(O.cookie, 'POST', `/api/channels/${handbook}/pages`, { title: 'Glue-ups' })).json.page
  const pageFile = new FormData()
  pageFile.append('file', new Blob([Buffer.from('1. glue 2. clamp')], { type: 'text/plain' }), 'steps.txt')
  const toPage = await fetch(`${BASE}/api/channels/${handbook}/pages/${guide.id}/files`, { method: 'POST', body: pageFile, headers: { cookie: O.cookie, origin: ORIGIN } }).then(async (r) => [r.status, (await r.json()).code])
  check('…nor a file for a page, the Master’s either', [409, 'LOCKED'], toPage)
  await http(O.cookie, 'DELETE', `/api/servers/${S}/roles/${admins.id}`)
  const general = a.defaultChannelId
  // Asked as the app asks (0.10.0): with the message that carries the link; the lock refuses before anything is fetched.
  // The preview stand-in is a server here (PREVIEW_TEST_ENDPOINTS), so a lock that didn't hold would ask it, never the
  // real site, and the check would see it asked
  const LOCKED_LINK = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
  // (the API under test's Redis, as every suite finds it: never one picked here, fix round 1 of 0.10.0 k4c)
  const redis = new Redis(envVar('REDIS_URL'))
  const PREVIEW_KEY = 'slandr:test:previews-url'
  const savedPreviews = await redis.get(PREVIEW_KEY)
  let standInAsked = 0
  const standIn = (await import('node:http')).createServer((req, res) => { standInAsked++; res.writeHead(404); res.end() })
  await new Promise((r) => standIn.listen(0, '127.0.0.1', r))
  await redis.set(PREVIEW_KEY, `http://127.0.0.1:${standIn.address().port}`)
  try {
    const [{ id: withLink }] = await query(`insert into messages (channel_id, author_id, content) values ($1, $2, $3) returning id`, [general, O.id, `Watch ${LOCKED_LINK}`])
    const lockedPreview = await http(O.cookie, 'GET', `/api/link-previews?url=${encodeURIComponent(LOCKED_LINK)}&messageId=${withLink}`)
    check('…and link previews are off for the server\'s channels: nothing fetched', [404, 'Link previews are off in that server.', 0], [lockedPreview.status, lockedPreview.json?.message, standInAsked])
  } finally {
    if (savedPreviews) await redis.set(PREVIEW_KEY, savedPreviews); else await redis.del(PREVIEW_KEY)
    redis.disconnect()
    standIn.close()
  }
  await lock({ serverId: S, key: 'onboarding', value: { rulesRequired: true } })
  check('onboarding is on and the rules required', [true, true], (await query(`select onboarding_enabled e, rules_required r from servers where id = $1`, [S])).map((r) => [r.e, r.r])[0])
  check('…and neither can be turned off', [409, 409, 200], [(await http(O.cookie, 'PUT', `/api/servers/${S}/onboarding`, { enabled: false })).status, (await http(O.cookie, 'PUT', `/api/servers/${S}/onboarding`, { rulesRequired: false })).status, (await http(O.cookie, 'PUT', `/api/servers/${S}/onboarding`, { welcome: 'Hi' })).status])

  // ------------------------------------------------------------ every server, and a server's own
  check('the other server has nothing yet', {}, (await me(O, S2)).locks)
  const all = await lock({ serverId: null, key: 'invites', value: { who: 'managers', maxHours: 168 }, reason: 'Instance rule' })
  check('a lock for every server reaches the one without its own', [200, 'instance', 'Instance rule'], [all.status, (await me(O, S2)).locks.invites?.scope, (await me(O, S2)).locks.invites?.reason])
  check('…while a server\'s own lock wins', 'server', (await me(O, S)).locks.invites?.scope)
  const listed = (await http(A.cookie, 'GET', `/api/instance/locks?serverId=${S}`)).json
  check('Instance admin sees the defaults and the server\'s own', [['invites'], ['files', 'icon', 'invites', 'name', 'onboarding', 'video']], [Object.keys(listed.instance), Object.keys(listed.server).sort()])
  check('unlocking the server\'s own leaves the instance\'s default', [200, 'instance'], [(await unlock('invites', S)).status, (await me(O, S)).locks.invites?.scope])
  check('unlocking the default frees both', [200, undefined, undefined], [(await unlock('invites')).status, (await me(O, S)).locks.invites, (await me(O, S2)).locks.invites])
  check('…and Create invites may be given again (the role must be given it back by hand)', 200, (await http(O.cookie, 'PATCH', `/api/servers/${S}/roles/${managers.id}`, { permissions: (MANAGE_SERVER | CREATE_INVITE).toString() })).status)
  check('unlocking what isn\'t locked', 404, (await unlock('invites')).status)
  // ------------------------------------------------------------ pausing posting (0.9.21)
  // (the Admin's socket early: an instance Admin's connection joins its rooms before it takes messages)
  const sockets = [await connect(O), await connect(U), await connect(A)]
  const [oS, uS, aS] = sockets
  const say = (sock, content, extra = {}) => emit(sock, 'message:send', { channelId: general, content, nonce: crypto.randomUUID(), ...extra })
  await http(O.cookie, 'PATCH', `/api/servers/${S}/safety`, { spamLimits: false })
  const first = await say(uS, 'before the pause')
  const asked = await say(oS, '', { poll: { question: 'Tea or coffee?', answers: [{ text: 'Tea' }, { text: 'Coffee' }], hours: 24 } })
  const pollId = (await query(`select id from polls where message_id = $1`, [asked.messageId]))[0].id
  const tea = (await query(`select id from poll_answers where poll_id = $1 order by position limit 1`, [pollId]))[0].id
  const hook = (await http(O.cookie, 'POST', `/api/servers/${S}/channels/${general}/webhooks`, { name: 'Feed' })).json.webhook
  const hookPost = (content) => fetch(hook.url.replace(ORIGIN, BASE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }))
  const thumbs = `/api/messages/${first.messageId}/reactions/${encodeURIComponent('👍')}`
  const filter = (await http(O.cookie, 'POST', `/api/servers/${S}/filters`, { name: 'Holds', words: ['middleman'], action: 'hold' })).json.filter
  const held = (await say(uS, 'need a middleman')).held
  // A picture posted before the pause, whose alt text is then changed (files allowed again for it)
  await unlock('files', S)
  // (the lock took Attach files from the roles for good, as it does: given back to @everyone by hand)
  const everyoneNow = BigInt((await query(`select permissions from roles where id = $1`, [everyone.id]))[0].permissions)
  await http(O.cookie, 'PATCH', `/api/servers/${S}/roles/${everyone.id}`, { permissions: (everyoneNow | ATTACH).toString() })
  const pic = new FormData()
  pic.append('file', new Blob([await sharp({ create: { width: 40, height: 30, channels: 3, background: '#2f6f5e' } }).png().toBuffer()], { type: 'image/png' }), 'pic.png')
  const upload = await fetch(`${BASE}/api/attachments?channelId=${general}`, { method: 'POST', body: pic, headers: { cookie: U.cookie, origin: ORIGIN } }).then((r) => r.json())
  const picId = upload.id ?? upload.attachment?.id
  await say(uS, 'with a picture', { attachmentIds: [picId] })
  const allServers = await lock({ serverId: null, key: 'posting', value: { paused: true }, reason: 'Everywhere' })
  check('posting is never paused for every server at once', [400, 'ONE_SERVER'], [allServers.status, allServers.json.code])
  check('…pausing asks why (every member reads it)', 400, (await lock({ serverId: S, key: 'posting', value: { paused: true } })).status)
  check('…and the value is only "paused"', 400, (await lock({ serverId: S, key: 'posting', value: { paused: false }, reason: 'x' })).status)
  const paused = await lock({ serverId: S, key: 'posting', value: { paused: true }, reason: 'Scam links over the weekend' })
  check('an Admin pauses posting in one server, with its reason in the access', [200, 'Scam links over the weekend'], [paused.status, (await me(U)).locks.posting?.reason])
  check('…the instance list tags it', true, (await http(A.cookie, 'GET', '/api/instance/servers')).json.servers.find((x) => x.id === S)?.postingPaused)
  const refused = await say(uS, 'during the pause')
  check('a member can’t post: PAUSED, with the reason', [false, 'PAUSED', 'Posting is paused by an instance Admin: Scam links over the weekend.'], [refused.success, refused.code, refused.error])
  check('…nor the Principal, nor in a thread', ['PAUSED', 'PAUSED'], [(await say(oS, 'me neither')).code, (await say(uS, 'a reply', { parentId: first.messageId })).code])
  check('…no polls', 'PAUSED', (await say(oS, '', { poll: { question: 'Again?', answers: [{ text: 'Yes' }, { text: 'No' }], hours: 24 } })).code)
  check('…no reactions (taking one away still works)', [403, 'PAUSED'], await http(U.cookie, 'PUT', thumbs).then((r) => [r.status, r.json?.code]))
  check('…no votes', [403, 'PAUSED'], await http(U.cookie, 'PUT', `/api/polls/${pollId}/votes`, { answerIds: [tea] }).then((r) => [r.status, r.json?.code]))
  check('…no edits', [403, 'PAUSED'], await http(U.cookie, 'PATCH', `/api/servers/${S}/channels/${general}/messages/${first.messageId}`, { content: 'edited' }).then((r) => [r.status, r.json?.code]))
  check('…no events', [403, 'PAUSED'], await http(O.cookie, 'POST', `/api/servers/${S}/events`, { name: 'Swap meet', startsAt: new Date(Date.now() + 7_200_000).toISOString(), kind: 'place', place: 'The hall' }).then((r) => [r.status, r.json?.code]))
  check('…a webhook waits too', [403, 'PAUSED'], await hookPost('a build passed').then((r) => [r.status, r.json?.code]))
  check('…nor a posted picture’s alt text', [403, 'PAUSED'], await http(U.cookie, 'PATCH', `/api/attachments/${picId}`, { altText: 'written while paused' }).then((r) => [r.status, r.json?.code]))
  check('…and a held message isn’t let through: it keeps waiting', [409, 'waiting'], [(await http(O.cookie, 'POST', `/api/servers/${S}/held/${held.id}/post`)).status, (await query(`select status from held_messages where id = $1`, [held.id]))[0].status])
  check('the Principal was told why', 1, (await query(`select count(*)::int n from user_notices where user_id = $1 and kind = 'settings-locked' and text like '%paused posting in%(Scam links over the weekend)%'`, [O.id]))[0].n)
  check('…audited on the instance and in the server', [1, 1], [
    (await query(`select count(*)::int n from audit_log where action = 'instance.lock' and details->>'key' = 'posting'`))[0].n,
    (await query(`select count(*)::int n from audit_log where server_id = $1 and action = 'lock.set' and details->>'key' = 'posting'`, [S]))[0].n])
  // An instance Admin looking in as a moderator can still post, to explain
  const look = await http(A.cookie, 'POST', `/api/instance/servers/${S}/view`, { mode: 'moderate' })
  const explained = await say(aS, 'We paused posting while the links are cleaned up.')
  check('an Admin looking in can post, to explain', [200, true], [look.status, explained.success ?? explained])
  await http(A.cookie, 'DELETE', `/api/instance/servers/${S}/view`)
  // A lockdown and its end don't lift it
  await http(O.cookie, 'PATCH', `/api/servers/${S}/safety`, { lockdown: true })
  await http(O.cookie, 'PATCH', `/api/servers/${S}/safety`, { lockdown: false })
  check('a lockdown and its end leave the pause', 'PAUSED', (await say(uS, 'after the lockdown')).code)
  check('unpausing: posting resumes', [200, true], [(await unlock('posting', S)).status, (await say(uS, 'back again')).success])
  check('…the held message can be let through now', 200, (await http(O.cookie, 'POST', `/api/servers/${S}/held/${held.id}/post`)).status)
  check('…the Principal was told', 1, (await query(`select count(*)::int n from user_notices where user_id = $1 and kind = 'settings-locked' and text like '%unpaused posting in%'`, [O.id]))[0].n)
  await http(O.cookie, 'DELETE', `/api/servers/${S}/filters/${filter.id}`)

  // ------------------------------------------------------------ a slow mode floor (0.9.21)
  const floor = await lock({ serverId: S, key: 'slowMode', value: { seconds: 30 }, reason: 'Keep it readable' })
  check('an Admin sets a slow mode floor (one of the steps)', [400, 200], [(await lock({ serverId: S, key: 'slowMode', value: { seconds: 7 } })).status, floor.status])
  check('…the form counts the channels it reaches', true, Array.isArray(floor.json.context?.slowModes) && floor.json.context.slowModes.length >= 1)
  const below = await http(O.cookie, 'PATCH', `/api/servers/${S}/channels/${general}`, { slowModeSeconds: 10 })
  check('a channel can’t go below it', [409, 'LOCKED', 'Slow mode here is at least 30 seconds, which is locked by an instance Admin: Keep it readable.'], [below.status, below.json.code, below.json.message])
  check('…nor off', 409, (await http(O.cookie, 'PATCH', `/api/servers/${S}/channels/${general}`, { slowModeSeconds: 0 })).status)
  check('…but can be longer', [200, 60], await http(O.cookie, 'PATCH', `/api/servers/${S}/channels/${general}`, { slowModeSeconds: 60 }).then((r) => [r.status, r.json.channel?.slowModeSeconds]))
  await query(`update channels set slow_mode_seconds = 0 where id = $1`, [general])
  check('a channel set shorter waits the floor: one message, then slow mode', [true, false, 'SLOW_MODE'], await (async () => {
    const one = await say(uS, 'one'), two = await say(uS, 'two')
    return [one.success, two.success, two.code]
  })())
  check('…with the floor’s wait left', true, await query(`select 1`).then(async () => {
    const r = await say(uS, 'three')
    return r.limit?.seconds > 20 && r.limit?.seconds <= 30
  }))
  check('the Principal was told the length', 1, (await query(`select count(*)::int n from user_notices where user_id = $1 and kind = 'settings-locked' and text like '%a slow mode floor of 30 seconds (Keep it readable)%'`, [O.id]))[0].n)
  check('a floor can be every server’s default', [200, 'instance', 5], await lock({ serverId: null, key: 'slowMode', value: { seconds: 5 } }).then(async (r) => [r.status, (await me(O, S2)).locks.slowMode?.scope, (await me(O, S2)).locks.slowMode?.value.seconds]))
  check('…the server’s own, longer, holds', 30, (await me(O, S)).locks.slowMode?.value.seconds)
  await lock({ serverId: null, key: 'slowMode', value: { seconds: 60 } })
  check('…and every server’s default, when longer, holds over the server’s own (the stricter one)', [60, 409], [(await me(O, S)).locks.slowMode?.value.seconds, (await http(O.cookie, 'PATCH', `/api/servers/${S}/channels/${general}`, { slowModeSeconds: 30 })).status])
  check('…and its Principal is told and its audit log says so, as for a server without its own (its own 30 s, every server’s 5 s and 1 minute)', [1, 3], [
    (await query(`select count(*)::int n from user_notices where user_id = $1 and kind = 'settings-locked' and text like '%The Workshop: a slow mode floor of 1 minute%'`, [O.id]))[0].n,
    (await query(`select count(*)::int n from audit_log where server_id = $1 and action = 'lock.set' and details->>'key' = 'slowMode'`, [S]))[0].n])
  check('…Instance admin still lists the server’s own as it is', 30, (await http(A.cookie, 'GET', `/api/instance/locks?serverId=${S}`)).json.server.slowMode?.value.seconds)
  check('unlocking: a channel can go below it again', [200, 200, 200], [(await unlock('slowMode', S)).status, (await unlock('slowMode')).status, (await http(O.cookie, 'PATCH', `/api/servers/${S}/channels/${general}`, { slowModeSeconds: 0 })).status])

  // ------------------------------------------------------------ mentions of everyone (0.9.21)
  const MENTION_EVERYONE = 1n << 5n
  const callers = (await http(O.cookie, 'POST', `/api/servers/${S}/roles`, { name: 'Callers', permissions: MENTION_EVERYONE.toString() })).json.role
  const crew = (await http(O.cookie, 'POST', `/api/servers/${S}/roles`, { name: 'Crew' })).json.role
  await http(O.cookie, 'PATCH', `/api/servers/${S}/roles/${crew.id}`, { mentionable: true })
  // (a channel of its own: the floor's wait from above is still running in #general)
  const talk = (await http(O.cookie, 'POST', `/api/servers/${S}/channels`, { name: 'talk' })).json.channel.id
  const stored = async (sock, content) => {
    const r = await sock.timeout(3000).emitWithAck('message:send', { channelId: talk, content, nonce: crypto.randomUUID() })
    return r.success ? (await query(`select content from messages where id = $1`, [r.messageId]))[0].content : r
  }
  check('before: the Principal’s @everyone pings, a member’s mentionable role pings', ['<!everyone> hello', `<@&${crew.id}> hello`], [await stored(oS, '<!everyone> hello'), await stored(uS, `<@&${crew.id}> hello`)])
  await lock({ serverId: S, key: 'mentions', value: { everyone: false }, reason: 'Pings flood' })
  check('locked: Mention everyone withheld from the Principal and stripped from the role', [false, false], [bit((await me(O)).permissions, MENTION_EVERYONE), bit((await query(`select permissions from roles where id = $1`, [callers.id]))[0].permissions, MENTION_EVERYONE)])
  check('…no role may be given it back', 409, (await http(O.cookie, 'PATCH', `/api/servers/${S}/roles/${callers.id}`, { permissions: MENTION_EVERYONE.toString() })).status)
  check('…the Principal’s @everyone reads as written, pinging nobody', '@everyone hello', await stored(oS, '<!everyone> hello'))
  check('…and a role anyone may mention notifies nobody', '@Crew hello', await stored(uS, `<@&${crew.id}> hello`))
  check('…nor does a poll’s question, the Principal’s', '@everyone poll under the lock', await (async () => {
    const r = await oS.timeout(3000).emitWithAck('message:send', { channelId: talk, content: '', nonce: crypto.randomUUID(), poll: { question: '<!everyone> poll under the lock', answers: [{ text: 'Yes' }, { text: 'No' }], hours: 24 } })
    return (await query(`select content from messages where id = $1`, [r.messageId]))[0]?.content
  })())
  check('…the Principal was told', 1, (await query(`select count(*)::int n from user_notices where user_id = $1 and kind = 'settings-locked' and text like '%mentions of everyone (Pings flood)%'`, [O.id]))[0].n)
  // An instance Admin looking in as a moderator is held to the lock as a member is (0.10.0 F9a, S108: before, a look
  // carried none of the server's locks, and its @everyone pinged every member)
  const looking = await http(A.cookie, 'POST', `/api/instance/servers/${S}/view`, { mode: 'moderate' })
  check('…an Admin’s moderating look: its @everyone reads as written too, and its Mention everyone is withheld', [200, '@everyone from the look', false],
    [looking.status, await stored(aS, '<!everyone> from the look'), bit((await me(A)).permissions, MENTION_EVERYONE)])
  await unlock('mentions', S)
  check('unlocked: the role still pings', `<@&${crew.id}> again`, await stored(uS, `<@&${crew.id}> again`))
  check('…and the look’s @everyone pings again', '<!everyone> the look again', await stored(aS, '<!everyone> the look again'))
  await http(A.cookie, 'DELETE', `/api/instance/servers/${S}/view`)

  // ------------------------------------------------------------ safety settings kept on (0.9.21)
  const base = `/api/servers/${S}`
  const scams = (await http(O.cookie, 'POST', `${base}/filters`, { name: 'Scams', words: ['free nitro', 'escrow'], action: 'refuse' })).json.filter
  await http(O.cookie, 'PATCH', `${base}/safety`, { newMemberWaitMinutes: 10, links: { invites: true } })
  const safety = async () => (await http(O.cookie, 'GET', `${base}/safety`)).json
  const keptLock = await lock({ serverId: S, key: 'safety', value: { newMemberWaitMinutes: 60, raid: true }, reason: 'Scam wave' })
  const keptValue = (await me(O)).locks.safety?.value
  check('an Admin keeps the safety settings: the server’s filters and link rules as they are, the wait raised, raid protection on',
    [200, true, true, 60, true], [keptLock.status, keptValue?.filters.includes(scams.id), keptValue?.links, keptValue?.newMemberWaitMinutes, keptValue?.raid])
  check('…the server’s wait was raised and raid protection turned on', [60, true], await safety().then((x) => [x.newMemberWaitMinutes, x.raid.autoLockdown]))
  check('…the form says what it keeps', [1, 0], [keptLock.json.context?.safety?.filters, keptLock.json.context?.safety?.lists.length])
  const shorter = await http(O.cookie, 'PATCH', `${base}/safety`, { newMemberWaitMinutes: 10 })
  check('a shorter wait is refused, a longer one passes', [409, 'New members here wait at least 1 hour, which is locked by an instance Admin: Scam wave.', 200], [shorter.status, shorter.json.message, (await http(O.cookie, 'PATCH', `${base}/safety`, { newMemberWaitMinutes: 1440 })).status])
  const raidNow = (await safety()).raid
  check('raid protection stays on', [409, 200], [(await http(O.cookie, 'PATCH', `${base}/safety`, { raid: { ...raidNow, autoLockdown: false } })).status, (await http(O.cookie, 'PATCH', `${base}/safety`, { raid: { ...raidNow, joins: 5 } })).status])
  const linksNow = (await safety()).links
  check('link rules: looser refused, stricter passes', [409, 200], [(await http(O.cookie, 'PATCH', `${base}/safety`, { links: { ...linksNow, invites: false } })).status, (await http(O.cookie, 'PATCH', `${base}/safety`, { links: { ...linksNow, scam: true, sites: 'except', siteList: ['bad.example'] } })).status])
  const put = (words, extra = {}) => http(O.cookie, 'PUT', `${base}/filters/${scams.id}`, { name: 'Scams', words, action: 'refuse', ...extra })
  const lessWords = await put(['free nitro'])
  check('a kept filter: a word taken out refused, a word added passes, a milder answer refused', [409, 'LOCKED', 200, 409], [lessWords.status, lessWords.json.code, (await put(['free nitro', 'escrow', 'middleman'])).status, (await put(['free nitro', 'escrow', 'middleman'], { action: 'report' })).status])
  check('…and it can’t be deleted', 409, (await http(O.cookie, 'DELETE', `${base}/filters/${scams.id}`)).status)
  const later = (await http(O.cookie, 'POST', `${base}/filters`, { name: 'Later', words: ['x'] })).json.filter
  check('a filter made after the lock is the server’s to delete', 204, (await http(O.cookie, 'DELETE', `${base}/filters/${later.id}`)).status)
  check('the Principal was told', 1, (await query(`select count(*)::int n from user_notices where user_id = $1 and kind = 'settings-locked' and text like '%its safety settings, kept on (Scam wave)%'`, [O.id]))[0].n)
  // Raid protection kept on can't be hollowed out (more joins or fewer seconds to call it a raid, a shorter lockdown)
  const raidKept = (await safety()).raid
  check('raid rules: looser refused, stricter passes', [409, 409, 200], [(await http(O.cookie, 'PATCH', `${base}/safety`, { raid: { ...raidKept, joins: 200 } })).status, (await http(O.cookie, 'PATCH', `${base}/safety`, { raid: { ...raidKept, seconds: 10 } })).status, (await http(O.cookie, 'PATCH', `${base}/safety`, { raid: { ...raidKept, joins: 4, ageGate: 'always' } })).status])
  // A kept filter on some channels, one of them deleted since: an edit isn't made looser by the channel that's gone
  const two = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'two' })).json.channel.id
  const some = (await http(O.cookie, 'POST', `${base}/filters`, { name: 'Some', words: ['scam'], scope: 'only', channelIds: [general, two] })).json.filter
  await lock({ serverId: S, key: 'safety', value: { newMemberWaitMinutes: 60, raid: true }, reason: 'Scam wave' })
  await http(O.cookie, 'DELETE', `${base}/channels/${two}`)
  check('…a kept filter whose channel was deleted still takes a word', 200, (await http(O.cookie, 'PUT', `${base}/filters/${some.id}`, { name: 'Some', words: ['scam', 'scams'], scope: 'only', channelIds: [general, two] })).status)
  // Every server's default: minimums only, reaching a server made after it, and the stricter of it and a server's own
  // (every server on the instance, other suites' too: the suite runs alone, and the default changes nobody's settings)
  // (a server with no lock of its own, a member just in, already in its call: it's every server's default that reaches it)
  const S4 = (await http(O.cookie, 'POST', '/api/servers', { name: 'In a call' })).json.server.id
  await joinByInvite(O, S4, U)
  const call = (await http(O.cookie, 'POST', `/api/servers/${S4}/channels`, { name: 'call', type: 'voice' })).json.channel
  const inCall = await lkJoined(call.id, U)
  await sleep(300)
  const heldInCall = async () => !!(await http(O.cookie, 'GET', `/api/servers/${S4}/voice`)).json.waiting?.[call.id]?.[U.id]
  check('(a member just in, in a call, with a microphone)', false, await heldInCall())
  const everyKept = await lock({ serverId: null, key: 'safety', value: { newMemberWaitMinutes: 1440, raid: true, filters: [scams.id], links: true } })
  await sleep(500)
  check('every server’s default holds who is in a call at once: listening only', true, await heldInCall())
  const S3 = (await http(O.cookie, 'POST', '/api/servers', { name: 'Later' })).json.server.id
  check('every server’s default keeps minimums only: no filters or links of anyone’s', [200, 0, false, 'instance'], [everyKept.status, everyKept.json.instance.safety?.value.filters.length, everyKept.json.instance.safety?.value.links, (await me(O, S3)).locks.safety?.scope])
  check('…it reaches a server made after it (its own wait still 0), whose wait it holds', [0, true], [(await http(O.cookie, 'GET', `/api/servers/${S3}/safety`)).json.newMemberWaitMinutes, !!(await http(O.cookie, 'GET', `/api/servers/${S3}/me/limits`)).json.newMemberUntil])
  check('…which can still raise its own wait a step, and not go below that', [200, 409], [(await http(O.cookie, 'PATCH', `/api/servers/${S3}/safety`, { newMemberWaitMinutes: 10 })).status, (await http(O.cookie, 'PATCH', `/api/servers/${S3}/safety`, { newMemberWaitMinutes: 0 })).status])
  check('…and over a server’s own lock, the stricter holds (the longer wait)', 1440, (await me(O, S)).locks.safety?.value.newMemberWaitMinutes)
  await http(O.cookie, 'DELETE', `/api/servers/${S3}`)
  check('unlocking: the filter can go again', [200, 200, 204], [(await unlock('safety', S)).status, (await unlock('safety')).status, (await http(O.cookie, 'DELETE', `${base}/filters/${scams.id}`)).status])
  await sleep(500)
  check('…and lifting every server’s default gives who is in a call their microphone back at once', false, await heldInCall())
  await lkLeft(call.id, U, inCall.sid, 'CLIENT_INITIATED')
  await http(O.cookie, 'DELETE', `/api/servers/${S4}`)
  // ------------------------------------------------------------ a reason with its own stop (0.10.0, K1b)
  // Each sentence brings its stop, so a reason written with one ("Scam wave.") read "…: Scam wave.." before
  const stops = []
  for (const reason of ['Scam wave.', 'Scam wave...', 'Why?', 'Stop!', 'Done。']) {
    const bare = reason.replace(/[.…?!。]+$/u, '')
    await lock({ serverId: S, key: 'name', value: { name: 'The Workshop' }, reason })
    const named = await http(O.cookie, 'PATCH', `/api/servers/${S}`, { name: 'Mine Again' })
    await lock({ serverId: S, key: 'video', value: { cameras: true, memberLimitMax: 4 }, reason })
    const sized = await http(O.cookie, 'POST', `/api/servers/${S}/channels`, { name: 'big', type: 'voice', memberLimit: 9 })
    await lock({ serverId: S, key: 'posting', value: { paused: true }, reason })
    const paused = await say(uS, 'during this pause')
    const told = (await query(`select text from user_notices where user_id = $1 and kind = 'settings-locked' and text like '%paused posting in%' order by created_at desc limit 1`, [O.id]))[0]?.text
    await unlock('posting', S); await unlock('video', S)
    stops.push([reason, named.json.message, sized.json.message, paused.error, told])
    check(`a reason "${reason}": one mark after it in the name's refusal, a voice channel's size, PAUSED and the Principal's notice`, [
      `The server's name is locked by an instance Admin: ${bare}.`,
      `A voice channel here takes at most 4 people, which is locked by an instance Admin: ${bare}.`,
      `Posting is paused by an instance Admin: ${bare}.`,
      `An instance Admin paused posting in Workshop (${bare}). Server settings shows what's locked.`,
    ], [named.json.message, sized.json.message, paused.error, told?.replace(/^An instance Admin paused posting in [^(]+\(/, 'An instance Admin paused posting in Workshop (')])
  }
  console.log(`  reasons with their own stop: ${JSON.stringify(stops.map(([r, n]) => [r, n]))}`)
  await lock({ serverId: S, key: 'name', value: { name: 'The Workshop' }, reason: 'Named by the instance' })
  check('…and a reason with no stop reads as before, byte for byte', "The server's name is locked by an instance Admin: Named by the instance.", (await http(O.cookie, 'PATCH', `/api/servers/${S}`, { name: 'Mine Again' })).json.message)

  for (const sock of sockets) sock.close()

  check('deleting the server takes its locks with it', [204, 0], [(await http(O.cookie, 'DELETE', `/api/servers/${S}`)).status, (await query(`select count(*)::int n from setting_locks where server_id = $1`, [S]))[0].n])
  await http(O.cookie, 'DELETE', `/api/servers/${S2}`)
} finally {
  await query(`delete from setting_locks where server_id is null`)
  for (const u of users) await deleteAccount(u)
}
await finish()
