// 0.7.7, making it yours: Midnight and animated images, compact voice
// channels, server order, custom status, server profiles and nicknames,
// banners and animated uploads, custom emoji, GIFs.
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, joinByInvite, connect, emit, sleep, BASE, ORIGIN, REPO, envVar, setRank, seededRole } from './helpers.mjs'

const P = 'it-yours'
await cleanupLeftovers(P)
const users = []
const sockets = []

// A stand-in for Klipy (0.9.14, KLIPY_TEST_ENDPOINTS, off in production): what it was asked is kept, and it answers
// one GIF. The instance's own key, GIF ratings and stand-in address are put back at the end.
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const KLIPY_TEST = 'slandr:test:klipy-url'
const klipyAsked = []
const klipy = createServer((req, res) => {
  klipyAsked.push(new URL(req.url, 'http://x'))
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ result: true, data: { has_next: false, data: [{ id: 1, title: 'cat', file: { md: { gif: { url: 'https://static.klipy.com/ii/a/b.gif', width: 200, height: 150 } } } }] } }))
})
await new Promise((r) => klipy.listen(0, '127.0.0.1', r))
const [savedKlipy] = await query(`select klipy_key, gif_rating from instance_settings where id = 1`)
const savedKlipyTest = await redis.get(KLIPY_TEST)
const send = (socket, channelId, content) => emit(socket, 'message:send', { channelId, content, nonce: crypto.randomUUID() })

try {
  const O = await signUp(P, 'owner', 'Theo Owner'), M = await signUp(P, 'member', 'Ines Member')
  users.push(O, M)
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Workshop' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${serverId}`
  await joinByInvite(O, serverId, M)

  // ------------------------------------------------------------ Midnight and animated images
  const update = (u, body) => http(u.cookie, 'POST', '/api/auth/update-user', body)
  check('Midnight is a theme', 200, (await update(M, { theme: 'midnight' })).status)
  check('System can use Midnight on a dark device', 200, (await update(M, { theme: 'system', darkTheme: 'midnight' })).status)
  check('…but not Light', 400, (await update(M, { darkTheme: 'light' })).status)
  check('animated images: always, hover or never', [200, 200, 400], [(await update(M, { animatedImages: 'hover' })).status, (await update(M, { animatedImages: null })).status, (await update(M, { animatedImages: 'sometimes' })).status])
  check('your accent over a theme’s (0.9.8): on or off, and nothing else', [200, 200, 400, true], [(await update(M, { accentOverTheme: true })).status, (await update(M, { accentOverTheme: false })).status, (await update(M, { accentOverTheme: 'yes' })).status, (await update(M, { accentOverTheme: true })).json?.user?.accentOverTheme ?? (await http(M.cookie, 'GET', '/api/auth/me')).json.user.accentOverTheme])
  check('animated avatars: like other images, or when talking', [200, 200, 200, 400], [(await update(M, { animatedAvatars: 'same' })).status, (await update(M, { animatedAvatars: null })).status, (await update(M, { animatedAvatars: 'speaking' })).status, (await update(M, { animatedAvatars: 'hover' })).status])
  check('people during a share (0.9.13): automatic, beside or under, and nothing else', [200, 200, 200, 400], [(await update(M, { callPeoplePlace: 'beside' })).status, (await update(M, { callPeoplePlace: null })).status, (await update(M, { callPeoplePlace: 'under' })).status, (await update(M, { callPeoplePlace: 'left' })).status])
  check('…kept with the account, and in the session for every device', ['under', 'under'], [(await query(`select call_people_place from "user" where id = $1`, [M.id]))[0].call_people_place, (await http(M.cookie, 'GET', '/api/auth/get-session?disableCookieCache=true')).json.user.callPeoplePlace])
  check('motion (0.9.13): unset on a new account, so it follows the device', null, (await query(`select motion from "user" where id = $1`, [O.id]))[0].motion)
  check('…full, calm or off, and nothing else', [200, 200, 200, 400], [(await update(M, { motion: 'calm' })).status, (await update(M, { motion: null })).status, (await update(M, { motion: 'off' })).status, (await update(M, { motion: 'reduced' })).status])
  check('…kept with the account, and in the session for every device', ['off', 'off'], [(await query(`select motion from "user" where id = $1`, [M.id]))[0].motion, (await http(M.cookie, 'GET', '/api/auth/get-session?disableCookieCache=true')).json.user.motion])
  check('spoken updates (0.9.13): on for a new account', true, (await query(`select speak_messages from "user" where id = $1`, [O.id]))[0].speak_messages)
  check('…off or on, and nothing else', [200, 200, 200, 400], [(await update(M, { speakMessages: false })).status, (await update(M, { speakMessages: true })).status, (await update(M, { speakMessages: false })).status, (await update(M, { speakMessages: 'quietly' })).status])
  check('…kept with the account, and in the session for every device', [false, false], [(await query(`select speak_messages from "user" where id = $1`, [M.id]))[0].speak_messages, (await http(M.cookie, 'GET', '/api/auth/get-session?disableCookieCache=true')).json.user.speakMessages])
  const saved = (await query(`select theme, dark_theme, animated_images, animated_avatars from "user" where id = $1`, [M.id]))[0]
  check('kept with the account', { theme: 'system', dark_theme: 'midnight', animated_images: null, animated_avatars: 'speaking' }, saved)
  const session = (await http(M.cookie, 'GET', '/api/auth/get-session?disableCookieCache=true')).json
  check('…and in the session, for every device', ['system', 'midnight', 'speaking'], [session.user.theme, session.user.darkTheme, session.user.animatedAvatars])

  // ------------------------------------------------------------ a voice channel's people as avatars
  const voiceId = (await http(O.cookie, 'GET', `${base}/channels`)).json.channels.find((c) => c.type === 'voice')?.id
    ?? (await http(O.cookie, 'POST', `${base}/channels`, { name: 'hangout', type: 'voice' })).json.channel.id
  const mSock = await connect(M); sockets.push(mSock)
  const heard = []
  mSock.on('voice:compact', (e) => heard.push(e))
  check('show a voice channel as avatars', 204, (await http(M.cookie, 'PUT', `${base}/channels/${voiceId}/compact`, { compact: true })).status)
  const listed = async (u) => (await http(u.cookie, 'GET', `${base}/channels`)).json.channels.find((c) => c.id === voiceId).compact
  check('…for you only, on every device', [true, false], [await listed(M), await listed(O)])
  await sleep(200)
  check('your other devices hear it', [{ serverId, channelId: voiceId, compact: true }], heard)
  check('only voice channels', 404, (await http(M.cookie, 'PUT', `${base}/channels/${general}/compact`, { compact: true })).status)
  check('say which', 400, (await http(M.cookie, 'PUT', `${base}/channels/${voiceId}/compact`, { compact: 'yes' })).status)
  await http(M.cookie, 'PUT', `${base}/channels/${voiceId}/compact`, { compact: false })
  check('back to a list', false, await listed(M))

  // ------------------------------------------------------------ your server order
  const more = []
  for (const name of ['Pottery', 'Book Club']) more.push((await http(O.cookie, 'POST', '/api/servers', { name })).json.server.id)
  const order = async (u) => (await http(u.cookie, 'GET', '/api/servers')).json.servers.map((s) => s.id)
  const oSock = await connect(O); sockets.push(oSock)
  const orders = []
  oSock.on('servers:order', (e) => orders.push(e.serverIds))
  check('newest at the end until ordered', [serverId, ...more], await order(O))
  const want = [more[1], serverId, more[0]]
  check('reorder your servers', [200, want], await http(O.cookie, 'PUT', '/api/users/me/servers/order', { serverIds: want }).then((r) => [r.status, r.json.serverIds]))
  check('…kept for every device', want, await order(O))
  await sleep(200)
  check('your other devices hear it', [want], orders)
  check('someone else’s servers aren’t yours to order', [serverId], (await http(M.cookie, 'PUT', '/api/users/me/servers/order', { serverIds: [more[0], serverId] })).json.serverIds)
  check('ids only', 400, (await http(O.cookie, 'PUT', '/api/users/me/servers/order', { serverIds: ['nope'] })).status)
  const later = (await http(O.cookie, 'POST', '/api/servers', { name: 'Climbing' })).json.server.id
  check('a server joined later goes at the end', [...want, later], await order(O))
  await sleep(200)
  check('…and your other tabs and devices hear of one you make (1.0.1)', [...want, later], orders.at(-1))
  check('leaving some out keeps them after, as they were', [more[0], more[1], serverId, later], (await http(O.cookie, 'PUT', '/api/users/me/servers/order', { serverIds: [more[0]] })).json.serverIds)
  for (const id of [...more, later]) await http(O.cookie, 'DELETE', `/api/servers/${id}`)

  // ------------------------------------------------------------ a custom status
  const updates = []
  oSock.on('user:updated', (e) => { if (e.user.id === M.id) updates.push(e.user.customStatus) })
  const inFour = new Date(Date.now() + 4 * 3600_000).toISOString()
  const setStatus = (body) => http(M.cookie, 'PUT', '/api/users/me/custom-status', body)
  check('set a status', [200, '🪚', 'Sanding the cabinet doors'], await setStatus({ emoji: '🪚', text: 'Sanding the cabinet doors', expiresAt: inFour }).then((r) => [r.status, r.json.customStatus.emoji, r.json.customStatus.text]))
  await sleep(200)
  check('everyone in your servers hears it', true, updates.some((u) => u?.text === 'Sanding the cabinet doors'))
  const memberStatus = async () => (await http(O.cookie, 'GET', `${base}/members`)).json.members.find((m) => m.id === M.id).customStatus
  check('in the members list, while you’re online', 'Sanding the cabinet doors', (await memberStatus())?.text)
  check('on your profile card', 'Sanding the cabinet doors', (await http(O.cookie, 'GET', `/api/users/${M.id}`)).json.user.customStatus?.text)
  check('up to 128 characters', 400, (await setStatus({ text: 'x'.repeat(129) })).status)
  check('something to say', 400, (await setStatus({ text: '  ' })).status)
  check('a time that hasn’t passed', 400, (await setStatus({ text: 'late', expiresAt: new Date(Date.now() - 1000).toISOString() })).status)
  await http(M.cookie, 'PUT', '/api/users/me/status', { status: 'invisible' })
  check('Invisible hides it', [null, null], [await memberStatus(), (await http(O.cookie, 'GET', `/api/users/${M.id}`)).json.user.customStatus])
  await http(M.cookie, 'PUT', '/api/users/me/status', { status: 'online' })
  await sleep(200)
  check('…and back, it’s announced again', 'Sanding the cabinet doors', updates.at(-1)?.text)
  await query(`update "user" set status_expires_at = now() - interval '1 second' where id = $1`, [M.id])
  check('it runs out', null, await memberStatus())
  await setStatus({ text: 'Back at 5' })
  check('or stays until cleared', 'Back at 5', (await memberStatus())?.text)
  check('clearing it', [204, null], [(await http(M.cookie, 'DELETE', '/api/users/me/custom-status')).status, await memberStatus()])

  // ------------------------------------------------------------ a profile for each server
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const everyone = roles.find((r) => r.isEveryone), moderator = seededRole(roles, 'proctor'), ministrator = seededRole(roles, 'provost')
  const CHANGE_NICK = 1n << 24n, MANAGE_NICKS = 1n << 25n, MANAGE_EMOJI = 1n << 23n
  check('new servers: everyone changes their own nickname', true, (BigInt(everyone.permissions) & CHANGE_NICK) !== 0n)
  check('Moderators manage nicknames; Ministrators also emoji and GIFs', [true, true, true], [(BigInt(moderator.permissions) & MANAGE_NICKS) !== 0n, (BigInt(ministrator.permissions) & MANAGE_NICKS) !== 0n, (BigInt(ministrator.permissions) & MANAGE_EMOJI) !== 0n])
  const profiles = []
  oSock.on('member:profile', (e) => profiles.push(e.profile))
  const setMine = (body) => http(M.cookie, 'PUT', `${base}/profiles/me`, body)
  // bit: server CHANGE_NICKNAME granted
  check('a nickname in Workshop', [200, 'Ines from the lathe', 'Ines Member'], await setMine({ nickname: 'Ines from the lathe', bio: 'Turns bowls on Saturdays.' }).then((r) => [r.status, r.json.profile.name, r.json.profile.accountName]))
  await sleep(200)
  check('everyone in the server hears it', 'Ines from the lathe', profiles.at(-1)?.name)
  const memberRow = async () => (await http(O.cookie, 'GET', `${base}/members`)).json.members.find((m) => m.id === M.id)
  check('the members list uses it, with the account name beside it', ['Ines from the lathe', 'Ines Member', 'Turns bowls on Saturdays.'], await memberRow().then((m) => [m.name, m.accountName, m.bio]))
  await send(mSock, general, 'Bowls are drying')
  const lastAuthor = (await http(O.cookie, 'GET', `${base}/channels/${general}/messages`)).json.messages.at(-1).author.name
  check('messages show it', 'Ines from the lathe', lastAuthor)
  check('up to 32 characters', 400, (await setMine({ nickname: 'x'.repeat(33) })).status)
  check('a banner color is a color', [400, 200], [(await setMine({ bannerColor: 'green' })).status, (await setMine({ bannerColor: '#2F6F5E' })).status])
  check('…kept in lower case', '#2f6f5e', (await memberRow()).bannerColor)
  // Without Change nickname (taken from @everyone), only clearing works.
  await http(O.cookie, 'PATCH', `${base}/roles/${everyone.id}`, { permissions: String(BigInt(everyone.permissions) & ~CHANGE_NICK) })
  // bit: server CHANGE_NICKNAME refused
  check('without Change nickname, no new one', 403, (await setMine({ nickname: 'Sneaky' })).status)
  check('…but clearing it still works', [200, 'Ines Member'], await setMine({ nickname: null }).then((r) => [r.status, r.json.profile.name]))
  await http(O.cookie, 'PATCH', `${base}/roles/${everyone.id}`, { permissions: everyone.permissions })
  // Manage nicknames: someone below you.
  const setTheirs = (u, id, body) => http(u.cookie, 'PUT', `${base}/profiles/${id}`, body)
  check('the Master sets someone’s nickname', [200, 'Ines from the lathe'], await setTheirs(O, M.id, { nickname: 'Ines from the lathe' }).then((r) => [r.status, r.json.profile.name]))
  check('a member can’t set the Master’s', 403, (await setTheirs(M, O.id, { nickname: 'Boss' })).status)
  // Manage nicknames without owning the server (0.10.0, K2): ranked above a plain member, refused without the bit and
  // let with it alone
  const Q = await signUp(P, 'helper', 'Quin Helper')
  users.push(Q)
  await joinByInvite(O, serverId, Q)
  const nicks = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Nicks', permissions: '0' })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${nicks.id}/members/${M.id}`)
  // bit: server MANAGE_NICKNAMES refused
  check('ranked above a member but without Manage nicknames, no setting theirs', 403, (await setTheirs(M, Q.id, { nickname: 'Q' })).status)
  await http(O.cookie, 'PATCH', `${base}/roles/${nicks.id}`, { permissions: String(MANAGE_NICKS) })
  // bit: server MANAGE_NICKNAMES granted
  check('…with Manage nicknames alone, set', [200, 'Quin at the bench'], await setTheirs(M, Q.id, { nickname: 'Quin at the bench' }).then((r) => [r.status, r.json.profile?.name]))
  await http(O.cookie, 'DELETE', `${base}/roles/${nicks.id}`)
  await http(O.cookie, 'PUT', `${base}/roles/${moderator.id}/members/${M.id}`)
  check('a Moderator can’t reach the Master either (rank)', 403, (await setTheirs(M, O.id, { nickname: 'Boss' })).status)
  check('clearing someone’s whole server profile', [200, 'Ines Member', [null, null]], await setTheirs(O, M.id, { clearProfile: true }).then((r) => [r.status, r.json.profile.name, [r.json.profile.own.nickname, r.json.profile.own.bannerColor]]))
  check('…recorded in the audit log', true, (await query(`select 1 from audit_log where server_id = $1 and action = 'member.profile.clear'`, [serverId])).length === 1)

  // ------------------------------------------------------------ banners, and images that stay animated
  const gif = readFileSync(new URL('./fixtures/bounce.gif', import.meta.url))
  const png = readFileSync(new URL('./fixtures/hills.png', import.meta.url))
  const upload = async (u, path, file, type, crop) => {
    const form = new FormData()
    if (crop) form.append('crop', JSON.stringify(crop))
    form.append('file', new Blob([file], { type }), type === 'image/gif' ? 'a.gif' : 'a.png')
    const res = await fetch(BASE + path, { method: 'POST', headers: { Cookie: u.cookie, Origin: ORIGIN }, body: form })
    return { status: res.status, json: await res.json().catch(() => null) }
  }
  const media = async (url) => { const r = await fetch(BASE + url); return { status: r.status, type: r.headers.get('content-type') } }
  const avatar = await upload(M, '/api/users/me/avatar', gif, 'image/gif', { x: 0.1, y: 0.1, w: 0.8, h: 0.8 })
  check('an animated avatar stays animated', [200, true], [avatar.status, /\.anim\.webp$/.test(avatar.json?.image ?? '')])
  check('…with its first frame beside it, for those who turned animation off', [200, 200], [(await media(avatar.json.image)).status, (await media(avatar.json.image.replace('.anim.webp', '.webp'))).status])
  const banner = await upload(M, '/api/users/me/banner', png, 'image/png', { x: 0, y: 0.1, w: 1, h: 0.8 })
  check('a banner', [200, false], [banner.status, /\.anim\./.test(banner.json?.banner ?? '')])
  check('a banner color', [200, '#2f6f5e'], await http(M.cookie, 'PUT', '/api/users/me/banner-color', { color: '#2F6F5E' }).then((r) => [r.status, r.json?.bannerColor]))
  check('…a color, or nothing', 400, (await http(M.cookie, 'PUT', '/api/users/me/banner-color', { color: 'teal' })).status)
  check('on your profile card', [banner.json.banner, '#2f6f5e'], await http(O.cookie, 'GET', `/api/users/${M.id}`).then((r) => [r.json.user.banner, r.json.user.bannerColor]))
  check('not an image', 400, (await upload(M, '/api/users/me/banner', Buffer.from('hello'), 'image/png')).status)
  // Your own avatar and banner in one server (Change nickname)
  const here = await upload(M, `${base}/profiles/me/avatar`, png, 'image/png')
  check('an avatar just for Workshop', [200, true], [here.status, here.json?.profile.image !== avatar.json.image])
  check('…in its members list', here.json?.profile.image, (await memberRow()).image)
  check('…and back to the account’s', avatar.json.image, (await http(M.cookie, 'DELETE', `${base}/profiles/me/avatar`)).json.profile.image)
  check('…with no banner of its own, the account’s shows', banner.json.banner, (await memberRow()).banner)
  await http(M.cookie, 'DELETE', '/api/users/me/banner')
  await http(M.cookie, 'DELETE', '/api/users/me/avatar')

  // ------------------------------------------------------------ a server's own emoji
  const clamp = readFileSync(new URL('./fixtures/clamp.png', import.meta.url))
  const addEmoji = async (u, name, file = clamp, type = 'image/png') => {
    const form = new FormData()
    form.append('name', name)
    form.append('file', new Blob([file], { type }), 'e.png')
    const res = await fetch(`${BASE}${base}/emoji`, { method: 'POST', headers: { Cookie: u.cookie, Origin: ORIGIN }, body: form })
    return { status: res.status, json: await res.json().catch(() => null) }
  }
  const emojiHeard = []
  mSock.on('emoji:changed', (e) => emojiHeard.push(e.serverId))
  const added = await addEmoji(O, 'Clamp')
  check('the Master adds an emoji (named in lower case)', [201, 'clamp', false], [added.status, added.json?.emoji.name, added.json?.emoji.animated])
  const clampId = added.json.emoji.id
  await sleep(200)
  check('everyone in the server hears', [serverId], emojiHeard)
  check('animated ones stay animated', true, (await addEmoji(O, 'bounce', gif, 'image/gif')).json?.emoji.animated)
  check('a name once per server', 409, (await addEmoji(O, 'clamp')).status)
  check('names: letters, numbers and _', 400, (await addEmoji(O, 'no spaces')).status)
  await http(O.cookie, 'PUT', `${base}/roles/${moderator.id}/members/${M.id}`)
  await http(O.cookie, 'DELETE', `${base}/roles/${moderator.id}/members/${M.id}`)
  // bit: server MANAGE_EMOJI refused
  check('without Manage emoji and GIFs, no adding', 403, (await addEmoji(M, 'sneaky')).status)
  check('everyone sees the list', ['bounce', 'clamp'], (await http(M.cookie, 'GET', `${base}/emoji`)).json.emoji.map((e) => e.name))
  // …and without owning the server (0.10.0, K2): a role holding Manage emoji and GIFs alone adds one
  const emojiRole = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Emoji', permissions: String(MANAGE_EMOJI) })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${emojiRole.id}/members/${M.id}`)
  const theirsToo = await addEmoji(M, 'vise')
  // bit: server MANAGE_EMOJI granted
  check('with Manage emoji and GIFs alone, a member adds one', [201, 'vise'], [theirsToo.status, theirsToo.json?.emoji.name])
  await http(O.cookie, 'DELETE', `${base}/emoji/${theirsToo.json?.emoji.id}`)
  await http(O.cookie, 'DELETE', `${base}/roles/${emojiRole.id}`)
  // In a message, and as a reaction
  const sentEmoji = await send(mSock, general, `Glue-up done <:clamp:${clampId}>`)
  check('in a message, as a token', `Glue-up done <:clamp:${clampId}>`, (await query(`select content from messages where id = $1`, [sentEmoji.messageId]))[0].content)
  const react = (u, emoji) => http(u.cookie, 'PUT', `/api/messages/${sentEmoji.messageId}/reactions/${encodeURIComponent(emoji)}`)
  check('as a reaction', 204, (await react(M, `custom:${clampId}`)).status)
  const other = (await http(O.cookie, 'POST', '/api/servers', { name: 'Elsewhere' })).json.server.id
  const theirs = await (async () => { const form = new FormData(); form.append('name', 'theirs'); form.append('file', new Blob([clamp], { type: 'image/png' }), 'e.png'); const r = await fetch(`${BASE}/api/servers/${other}/emoji`, { method: 'POST', headers: { Cookie: O.cookie, Origin: ORIGIN }, body: form }); return (await r.json()).emoji.id })()
  check('only this server’s emoji react here', 400, (await react(O, `custom:${theirs}`)).status)
  await http(O.cookie, 'DELETE', `/api/servers/${other}`)
  check('renaming', [200, 'big_clamp'], await http(O.cookie, 'PATCH', `${base}/emoji/${clampId}`, { name: 'big_clamp' }).then((r) => [r.status, r.json?.emoji.name]))
  check('removing', 204, (await http(O.cookie, 'DELETE', `${base}/emoji/${clampId}`)).status)
  check('…each recorded in the audit log', ['emoji.add', 'emoji.remove', 'emoji.rename'], (await query(`select distinct action from audit_log where server_id = $1 and action like 'emoji.%' order by action`, [serverId])).map((r) => r.action))
  await query(`update instance_settings set emoji_limit = 1`)
  check('a limit per server', 409, (await addEmoji(O, 'one_too_many')).status)
  await query(`update instance_settings set emoji_limit = 100`)

  // ------------------------------------------------------------ GIFs: yours, the server's, Klipy
  const postFile = async (u, path, file, type, fields = {}) => {
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.append(k, v)
    form.append('file', new Blob([file], { type }), 'g.gif')
    const res = await fetch(BASE + path, { method: 'POST', headers: { Cookie: u.cookie, Origin: ORIGIN }, body: form })
    return { status: res.status, json: await res.json().catch(() => null) }
  }
  const mineGif = await postFile(M, '/api/gifs/mine', gif, 'image/gif')
  check('upload a GIF of your own', [201, 1, true], [mineGif.status, mineGif.json?.gifs.length, /\.anim\.webp$/.test(mineGif.json?.gifs[0]?.url ?? '')])
  const serverGif = await postFile(O, `${base}/gifs`, gif, 'image/gif', { name: 'Bounce' })
  check('the Master adds one to Workshop', [201, 'Bounce'], [serverGif.status, serverGif.json?.gifs[0]?.alt])
  check('…not someone without Manage emoji and GIFs', 403, (await postFile(M, `${base}/gifs`, gif, 'image/gif')).status)
  check('everyone sees Workshop’s GIFs', 1, (await http(M.cookie, 'GET', `${base}/gifs`)).json.gifs.length)
  const gifUrl = serverGif.json.gifs[0].url
  const saveIt = (body) => http(M.cookie, 'POST', '/api/gifs/mine/save', body)
  check('save one from a message: a copy, kept as yours', [201, 2], await saveIt({ url: `http://localhost:5173${gifUrl}` }).then((r) => [r.status, r.json?.gifs.length]))
  check('…once', 2, (await saveIt({ url: gifUrl })).json?.gifs.length)
  check('Klipy’s GIFs can’t be kept (its terms)', 400, (await saveIt({ url: 'https://static.klipy.com/ii/abc/def.gif' })).status)
  check('only GIFs stored here', 400, (await saveIt({ url: '/media/avatars/x/0123456789abcdef0123456789abcdef.webp' })).status)
  const keep = (await http(M.cookie, 'GET', '/api/gifs/mine')).json.gifs
  const fileAt = async (url) => (await fetch(BASE + url, { headers: { Cookie: M.cookie, Origin: ORIGIN } })).status
  check('removing one of yours', [204, 1], [(await http(M.cookie, 'DELETE', `/api/gifs/mine/${keep[0].id}`)).status, (await http(M.cookie, 'GET', '/api/gifs/mine')).json.gifs.length])
  check('…nobody posted it: its file goes with it', 404, await fileAt(keep[0].url))
  check('…not someone else’s', 404, (await http(O.cookie, 'DELETE', `/api/gifs/mine/${keep[1].id}`)).status)
  // Posted in a message (as an app may send it: this instance's address in front, among other words): its file stays as
  // the server's GIF goes, so the message still shows it (0.9.18; the orphan sweep takes it once nothing posts it)
  await query(`insert into messages (channel_id, author_id, content) values ($1, $2, $3)`, [general, O.id, `look  http://localhost:5173${gifUrl}?v=1 ha`])
  check('removing Workshop’s', 204, (await http(O.cookie, 'DELETE', `${base}/gifs/${serverGif.json.gifs[0].id}`)).status)
  check('…a message still posts it: its file stays, animation and still', [200, 200], [await fileAt(gifUrl), await fileAt(gifUrl.replace(/\.anim\.webp$/, '.webp'))])
  await query(`update instance_settings set gif_limit = 0`)
  check('a limit per server', 409, (await postFile(O, `${base}/gifs`, gif, 'image/gif')).status)
  await query(`update instance_settings set gif_limit = 50`)
  const settingsBefore = (await query(`select klipy_key from instance_settings where id = 1`))[0].klipy_key
  if (!settingsBefore) {
    check('no Klipy key: no search', 404, (await http(M.cookie, 'GET', '/api/gifs/search?q=cat')).status)
    check('…and the instance says so', false, (await http(M.cookie, 'GET', '/api/instance')).json.instance.gifSearch)
  }
  check('only Admins set the Klipy key', 403, (await http(M.cookie, 'PUT', '/api/instance/klipy', { key: 'not-a-real-key-123' })).status)
  await setRank(O.id, 'admin')
  check('a key Klipy refuses isn’t saved', 400, (await http(O.cookie, 'PUT', '/api/instance/klipy', { key: 'not-a-real-key-123' })).status)

  // ------------------------------------------------------------ Klipy's content filter (0.9.14), against the stand-in
  await redis.set(KLIPY_TEST, `http://127.0.0.1:${klipy.address().port}`)
  await query(`update instance_settings set gif_rating = 'pg-13' where id = 1`)
  klipyAsked.length = 0
  check('a key is checked with Klipy (the stand-in)', [200, true], await http(O.cookie, 'PUT', '/api/instance/klipy', { key: 'stand-in-key-123' }).then((r) => [r.status, r.json?.gifSearch]))
  const lastAsk = () => klipyAsked[klipyAsked.length - 1]
  const asked = (u) => ({ path: u.pathname.replace(/^\/[^/]+/, ''), filter: u.searchParams.get('content_filter'), rating: u.searchParams.get('rating') })
  check('…with the content filter, never a rating', { path: '/gifs/search', filter: 'low', rating: null }, asked(lastAsk()))
  check('the GIF ratings start at PG-13, for Admins only', [200, { gifSearch: true, rating: 'pg-13' }, 403],
    [(await http(O.cookie, 'GET', '/api/instance/klipy')).status, (await http(O.cookie, 'GET', '/api/instance/klipy')).json, (await http(M.cookie, 'GET', '/api/instance/klipy')).status])
  check('only Admins choose them', 403, (await http(M.cookie, 'PUT', '/api/instance/klipy/rating', { rating: 'r' })).status)
  check('G, PG, PG-13 or R, and nothing else', [400, 400], [(await http(O.cookie, 'PUT', '/api/instance/klipy/rating', { rating: 'nc-17' })).status, (await http(O.cookie, 'PUT', '/api/instance/klipy/rating', {})).status])
  const search = async (u, extra = '') => {
    const r = await http(u.cookie, 'GET', `/api/gifs/search?q=cat${extra}`)
    return r.status === 200 ? asked(lastAsk()).filter : `status ${r.status}`
  }
  const sent = {}
  for (const rating of ['g', 'pg', 'pg-13', 'r']) {
    check(`choosing ${rating}`, [200, rating], await http(O.cookie, 'PUT', '/api/instance/klipy/rating', { rating }).then((r) => [r.status, r.json?.rating]))
    await http(M.cookie, 'GET', '/api/gifs/search?q=')
    sent[rating] = [asked(lastAsk()).path, asked(lastAsk()).filter, await search(M)]
  }
  check('each rating is Klipy’s filter, on trending and on search: high, medium, low, off',
    { g: ['/gifs/trending', 'high', 'high'], pg: ['/gifs/trending', 'medium', 'medium'], 'pg-13': ['/gifs/trending', 'low', 'low'], r: ['/gifs/trending', 'off', 'off'] }, sent)
  check('…each change in the audit log, with what it was', [['g', 'pg-13'], ['pg', 'g'], ['pg-13', 'pg'], ['r', 'pg-13']],
    (await query(`select details from audit_log where action = 'instance.klipy.rating' and actor_id = $1 order by created_at`, [O.id])).map((r) => [r.details.rating, r.details.before]))
  const audits = async () => (await query(`select count(*)::int as n from audit_log where action = 'instance.klipy.rating' and actor_id = $1`, [O.id]))[0].n
  const n = await audits()
  await http(O.cookie, 'PUT', '/api/instance/klipy/rating', { rating: 'r' })
  check('…and choosing the same again isn’t a change', n, await audits())

  // R in a channel marked 18 and over, only for someone who has said they're 18 or older; the server decides
  check('choosing PG', 200, (await http(O.cookie, 'PUT', '/api/instance/klipy/rating', { rating: 'pg' })).status)
  const adultOnly = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'after-dark' })).json.channel.id
  check('a channel marked 18 and over', 200, (await http(O.cookie, 'PATCH', `${base}/channels/${adultOnly}`, { ageRestricted: true })).status)
  check('someone who hasn’t answered gets the Admin’s level there', 'medium', await search(M, `&channelId=${adultOnly}`))
  check('M says yes', 200, (await http(M.cookie, 'PUT', '/api/users/me/adult', { adult: true })).status)
  check('…then R (off) there', 'off', await search(M, `&channelId=${adultOnly}`))
  check('…the Admin’s level in a channel that isn’t marked', 'medium', await search(M, `&channelId=${general}`))
  const N = await signUp(P, 'outsider', 'Nadia Outsider'); users.push(N)
  await http(N.cookie, 'PUT', '/api/users/me/adult', { adult: true })
  check('…and for someone 18 or older who isn’t in that server', 'medium', await search(N, `&channelId=${adultOnly}`))
  const dmId = (await http(O.cookie, 'POST', '/api/dms', { userId: M.id })).json?.channelId
  check('…and in direct messages', ['string', 'medium'], [typeof dmId, await search(M, `&channelId=${dmId}`)])
  check('a client can’t ask for a looser level', ['medium', 'medium', 'medium'],
    [await search(M, '&content_filter=off'), await search(M, '&rating=r&content_filter=off&filter=off'), await search(M, `&channelId=not-a-channel&content_filter=off`)])
  check('turning search off', 200, (await http(O.cookie, 'PUT', '/api/instance/klipy', { key: null })).status)
  await setRank(O.id, 'host')
  for (const g of (await http(M.cookie, 'GET', '/api/gifs/mine')).json.gifs) await http(M.cookie, 'DELETE', `/api/gifs/mine/${g.id}`)

  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
} catch (err) {
  check(`suite finished (${String(err).split('\n')[0]})`, true, false)
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
  await query(`update instance_settings set klipy_key = $1, gif_rating = $2 where id = 1`, [savedKlipy.klipy_key, savedKlipy.gif_rating])
  if (savedKlipyTest) await redis.set(KLIPY_TEST, savedKlipyTest); else await redis.del(KLIPY_TEST)
  redis.disconnect()
  klipy.close()
}
await finish()
