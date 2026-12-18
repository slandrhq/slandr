// 0.10.0 (S19, W1 N1): a page on another site or address under the same domain gets someone's session cookie sent with
// its writes and with the socket's handshake. Slandr's routes refuse such a write (403 FOREIGN_ORIGIN) before anything
// is read, the handshake is refused on both transports, and Better Auth's own check is on under NODE_ENV=test too. What
// a browser on the instance's own pages sends, and bots, webhooks and LiveKit, go through as before.
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, lkWebhook, sleep, BASE, ORIGIN, REPO } from './helpers.mjs'

const { io } = createRequire(`${REPO}/apps/client/package.json`)('socket.io-client')
const P = 'it-fo'
await cleanupLeftovers(P)
const users = []
const sockets = []
// Another address under the same domain (localtest.me resolves to 127.0.0.1): not the instance's
const EVIL = 'http://evil.localtest.me:8080'
const PNG = readFileSync(`${REPO}/apps/server/test/integration/fixtures/clamp.png`)

/** A request as a browser page sends it: the given Origin (null: none) and Sec-Fetch-Site (null: none). */
async function raw(cookie, method, path, { origin = EVIL, site = 'same-site', body, type, token } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Accept-Language': 'en',
      ...(origin !== null && { Origin: origin }),
      ...(site !== null && { 'Sec-Fetch-Site': site }),
      ...(cookie && { Cookie: cookie }),
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(type && { 'Content-Type': type }),
    },
    body,
  })
  const text = await res.text()
  let json
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  return { status: res.status, json }
}
const avatar = (cookie, opts = {}) => {
  const fd = new FormData()
  fd.append('file', new Blob([PNG], { type: 'image/png' }), 'a.png')
  return raw(cookie, 'POST', '/api/users/me/avatar', { ...opts, body: fd })
}
const tally = (results) => results.reduce((m, r) => ({ ...m, [`${r.status}${r.json?.code ? ` ${r.json.code}` : ''}`]: (m[`${r.status}${r.json?.code ? ` ${r.json.code}` : ''}`] ?? 0) + 1 }), {})

/** A handshake: resolves 'connected' or the refusal. */
function handshake({ cookie, origin = EVIL, site, transport = 'websocket', token, bearer } = {}) {
  return new Promise((resolve) => {
    const s = io(BASE, {
      transports: [transport], reconnection: false, forceNew: true, timeout: 6000,
      ...(token && { auth: { token } }),
      extraHeaders: { ...(cookie && { Cookie: cookie }), ...(origin !== null && { Origin: origin }), ...(site && { 'Sec-Fetch-Site': site }), ...(bearer && { Authorization: `Bearer ${bearer}` }) },
    })
    sockets.push(s)
    s.on('connect', () => resolve({ state: 'connected', s }))
    s.on('connect_error', (e) => resolve({ state: `refused: ${e.message}`, s }))
  })
}

try {
  const attacker = await signUp(P, 'attacker', 'Fo Attacker')
  users.push(attacker)
  const victims = []
  for (let i = 0; i < 10; i++) victims.push(await signUp(P, `victim${i}`, `Fo Victim ${i}`, { host: true }))
  users.push(...victims)

  // ------------------------------------------------------------ three writes a page can send without asking first (a POST
  // with no body, a multipart upload, another no-body POST), 30 at once, each way of telling
  const friendCode = (await http(attacker.cookie, 'GET', '/api/friends/link')).json
  const linkCode = friendCode.code ?? friendCode.link?.code
  const ways = [
    ['a foreign Origin (Sec-Fetch-Site: same-site)', { origin: EVIL, site: 'same-site' }],
    ['Origin: null', { origin: 'null', site: 'cross-site' }],
    ['no Origin, Sec-Fetch-Site: cross-site', { origin: null, site: 'cross-site' }],
  ]
  for (const [i, [label, opts]] of ways.entries()) {
    const bait = (await http(attacker.cookie, 'POST', '/api/servers', { name: `Fo bait ${i}` })).json
    const code = (await http(attacker.cookie, 'POST', `/api/servers/${bait.server.id}/invites`, {})).json.invite.code
    const imagesBefore = await query(`select id, image from "user" where id = any($1)`, [victims.map((v) => v.id)])
    const name = `Fo made cross-origin ${i}`
    await query(`delete from friends where user_id = $1 or friend_id = $1`, [attacker.id])
    const results = await Promise.all(victims.flatMap((v) => [
      raw(v.cookie, 'POST', `/api/invites/${code}/accept`, opts),
      avatar(v.cookie, opts),
      raw(v.cookie, 'POST', `/api/friends/links/${linkCode}`, opts),
    ]))
    // (and a JSON body sent as text/plain, the one way a page sends JSON without asking first: refused the same)
    const plain = await raw(victims[0].cookie, 'POST', '/api/servers', { ...opts, type: 'text/plain', body: JSON.stringify({ name }) })
    console.log(`  ${label}: ${JSON.stringify(tally(results))}`)
    check(`${label}: all 30 writes refused, 403 FOREIGN_ORIGIN`, 30, results.filter((r) => r.status === 403 && r.json?.code === 'FOREIGN_ORIGIN').length)
    check(`${label}: …in words`, 'This came from a page that isn’t this instance’s, so it wasn’t done. Open the app at its own address and try again.', results[0].json?.message)
    check(`${label}: no victim joined the attacker's server`, 0, (await query(`select count(*)::int as n from server_members where server_id = $1 and user_id <> $2`, [bait.server.id, attacker.id]))[0].n)
    const imagesAfter = await query(`select id, image from "user" where id = any($1)`, [victims.map((v) => v.id)])
    check(`${label}: no victim's picture changed`, JSON.stringify(imagesBefore.sort((a, b) => a.id.localeCompare(b.id))), JSON.stringify(imagesAfter.sort((a, b) => a.id.localeCompare(b.id))))
    check(`${label}: no victim became the attacker's friend`, 0, (await query(`select count(*)::int as n from friends where friend_id = $1`, [attacker.id]))[0].n)
    console.log(`  (text/plain POST /api/servers: ${plain.status} ${plain.json?.code ?? plain.json?.error ?? ''})`)
    check(`${label}: a text/plain JSON body is refused the same way`, 'FOREIGN_ORIGIN', plain.json?.code)
    check(`${label}: no server was made`, 0, (await query(`select count(*)::int as n from servers where name = $1`, [name]))[0].n)
  }

  // ------------------------------------------------------------ Better Auth's own check, on under NODE_ENV=test (N1)
  const v0 = victims[0]
  const renamed = await raw(v0.cookie, 'POST', '/api/auth/update-user', { type: 'application/json', body: JSON.stringify({ name: 'Fo pwned' }) })
  check('Better Auth: update-user from a foreign Origin with the cookie is refused (403)', 403, renamed.status)
  check('…and the name stays', 'Fo Victim 0', (await query(`select name from "user" where id = $1`, [v0.id]))[0].name)
  check('Better Auth: a sign-in from a foreign page is refused too', 403, (await raw(null, 'POST', '/api/auth/sign-in/email', { type: 'application/json', body: JSON.stringify({ email: v0.email, password: 'password1234' }) })).status)

  // ------------------------------------------------------------ handshakes: 20 WebSocket and 20 polling, at once
  const channel = (await http(attacker.cookie, 'POST', '/api/servers', { name: 'Fo socket bait' })).json
  const sockCode = (await http(attacker.cookie, 'POST', `/api/servers/${channel.server.id}/invites`, {})).json.invite.code
  for (const v of victims) await http(v.cookie, 'POST', `/api/invites/${sockCode}/accept`)
  const shakes = await Promise.all([
    ...victims.flatMap((v) => [handshake({ cookie: v.cookie }), handshake({ cookie: v.cookie, site: 'same-site' })]),
    ...victims.flatMap((v) => [handshake({ cookie: v.cookie, transport: 'polling' }), handshake({ cookie: v.cookie, transport: 'polling', site: 'same-site' })]),
  ])
  const connected = shakes.filter((h) => h.state === 'connected')
  console.log(`  40 foreign handshakes: ${connected.length} connected, ${shakes.length - connected.length} refused (${[...new Set(shakes.filter((h) => h.state !== 'connected').map((h) => h.state))].join(', ')})`)
  check('40 foreign-Origin handshakes with cookies (20 WebSocket, 20 polling): none connects', 0, connected.length)
  if (connected.length) {
    const s = connected[0].s
    await s.timeout(3000).emitWithAck('channel:join', { channelId: channel.defaultChannelId }).catch(() => null)
    const sent = await s.timeout(3000).emitWithAck('message:send', { nonce: crypto.randomUUID(), channelId: channel.defaultChannelId, content: 'Fo posted from a foreign page' }).catch((e) => ({ timeout: e.message }))
    console.log(`  (one of them posted as a victim: ${JSON.stringify(sent).slice(0, 80)})`)
  }
  check('no message was posted through them', 0, (await query(`select count(*)::int as n from messages where channel_id = $1 and content = 'Fo posted from a foreign page'`, [channel.defaultChannelId]))[0].n)
  for (const h of shakes) h.s.close()

  // ------------------------------------------------------------ the socket rule from every side
  const owner = await signUp(P, 'botowner', 'Fo Bot Owner')
  users.push(owner)
  const bot = (await http(owner.cookie, 'POST', '/api/bots', { name: 'Fo Bot 0' })).json
  const matrix = [
    ['cookie, the instance\'s Origin, WebSocket', { cookie: v0.cookie, origin: ORIGIN }, 'connected'],
    ['cookie, the instance\'s Origin, polling', { cookie: v0.cookie, origin: ORIGIN, transport: 'polling' }, 'connected'],
    ['cookie, the instance\'s Origin, Sec-Fetch-Site same-site (the app on another port of the same host)', { cookie: v0.cookie, origin: ORIGIN, site: 'same-site' }, 'connected'],
    ['cookie, no Origin, no Sec-Fetch-Site', { cookie: v0.cookie, origin: null }, 'connected'],
    ['cookie, no Origin, Sec-Fetch-Site same-origin', { cookie: v0.cookie, origin: null, site: 'same-origin' }, 'connected'],
    ['cookie, no Origin, Sec-Fetch-Site none', { cookie: v0.cookie, origin: null, site: 'none' }, 'connected'],
    ['cookie, no Origin, Sec-Fetch-Site same-site', { cookie: v0.cookie, origin: null, site: 'same-site' }, 'refused'],
    ['cookie, no Origin, Sec-Fetch-Site cross-site, polling', { cookie: v0.cookie, origin: null, site: 'cross-site', transport: 'polling' }, 'refused'],
    ['cookie, Origin null', { cookie: v0.cookie, origin: 'null' }, 'refused'],
    ['token in auth, foreign Origin, no cookie', { token: bot.token }, 'connected'],
    ['token in auth, foreign Origin, no cookie, polling', { token: bot.token, transport: 'polling' }, 'connected'],
    ['token as a Bearer header with a cookie, foreign Origin', { bearer: bot.token, cookie: v0.cookie }, 'connected'],
    ['no cookie, no token, foreign Origin (signed out)', { origin: EVIL }, 'refused'],
  ]
  for (const [label, opts, want] of matrix) {
    const h = await handshake(opts)
    check(`socket: ${label}`, want, h.state === 'connected' ? 'connected' : 'refused')
    h.s.close()
  }

  // ------------------------------------------------------------ honest use
  const honest = (await http(attacker.cookie, 'POST', '/api/servers', { name: 'Fo honest' })).json
  const honestCode = (await http(attacker.cookie, 'POST', `/api/servers/${honest.server.id}/invites`, {})).json.invite.code
  const own = { origin: ORIGIN, site: 'same-origin' }
  check('the instance\'s Origin: an invite is accepted', 200, (await raw(v0.cookie, 'POST', `/api/invites/${honestCode}/accept`, own)).status)
  check('…a picture uploaded', 200, (await avatar(v0.cookie, own)).status)
  check('…a friend link taken', 200, (await raw(v0.cookie, 'POST', `/api/friends/links/${linkCode}`, own)).status)
  check('…a server made', 201, (await raw(v0.cookie, 'POST', '/api/servers', { ...own, type: 'application/json', body: JSON.stringify({ name: 'Fo honest made' }) })).status)
  check('…and with Sec-Fetch-Site same-site (the app\'s Vite on another port)', 201, (await raw(v0.cookie, 'POST', '/api/servers', { origin: ORIGIN, site: 'same-site', type: 'application/json', body: JSON.stringify({ name: 'Fo honest made 2' }) })).status)
  check('Better Auth: update-user from the instance\'s Origin', 200, (await raw(v0.cookie, 'POST', '/api/auth/update-user', { ...own, type: 'application/json', body: JSON.stringify({ name: 'Fo Victim 0' }) })).status)
  check('a write with a cookie and neither header passes (a script; old browsers)', 201, (await raw(v0.cookie, 'POST', '/api/servers', { origin: null, site: null, type: 'application/json', body: JSON.stringify({ name: 'Fo script made' }) })).status)
  check('a GET from a foreign Origin with the cookie is answered (CORS keeps it from the page)', 200, (await raw(v0.cookie, 'GET', '/api/users/me')).status)

  // 20 bots with the foreign Origin and no cookie: post over HTTP, connect and post over the socket
  const owners = [owner]
  for (let i = 1; i < 4; i++) { const o = await signUp(P, `botowner${i}`, `Fo Bot Owner ${i}`); owners.push(o); users.push(o) }
  const room = (await http(owner.cookie, 'POST', '/api/servers', { name: 'Fo bots' })).json
  await http(owner.cookie, 'POST', `/api/servers/${room.server.id}/bots`, { botId: bot.bot.id })
  const tokens = [bot.token]
  for (let i = 1; i < 20; i++) {
    const o = owners[Math.floor(i / 5)]
    const made = (await http(o.cookie, 'POST', '/api/bots', { name: `Fo Bot ${i}` })).json
    await http(o.cookie, 'PATCH', `/api/bots/${made.bot.id}`, { public: true })
    await http(owner.cookie, 'POST', `/api/servers/${room.server.id}/bots`, { botId: made.bot.id })
    tokens.push(made.token)
  }
  const posted = await Promise.all(tokens.map((t, i) => raw(null, 'PUT', '/api/bots/me/about', { token: t, type: 'application/json', body: JSON.stringify({ bio: `Fo bot ${i}, written over HTTP` }) })))
  check('20 bots, foreign Origin, no cookie: each writes over HTTP (its About)', 20, posted.filter((r) => r.status < 300).length)
  const botShakes = await Promise.all(tokens.map((t) => handshake({ token: t })))
  check('…and each connects', 20, botShakes.filter((h) => h.state === 'connected').length)
  const botSent = await Promise.all(botShakes.filter((h) => h.state === 'connected').map((h, i) => h.s.timeout(4000).emitWithAck('message:send', { nonce: crypto.randomUUID(), channelId: room.defaultChannelId, content: `Fo bot ${i} over the socket` }).catch((e) => ({ timeout: e.message }))))
  check('…and posts over the socket', 20, botSent.filter((r) => r?.success).length)
  for (const h of botShakes) h.s.close()

  // A webhook (no cookie) and LiveKit's webhook
  const hook = (await http(owner.cookie, 'POST', `/api/servers/${room.server.id}/channels/${room.defaultChannelId}/webhooks`, { name: 'Fo Hook' })).json.webhook
  const hookUrl = hook.url.replace(ORIGIN, '')
  check('a webhook posts (no cookie, foreign Origin)', true, [200, 201, 204].includes((await raw(null, 'POST', hookUrl, { type: 'application/json', body: JSON.stringify({ content: 'Fo from a webhook' }) })).status))
  const lk = await lkWebhook({ event: 'room_started', room: { name: `fo-${crypto.randomUUID()}` } })
  check('LiveKit\'s webhook is answered', true, lk < 300)
} finally {
  for (const s of sockets) s.close()
  await sleep(200)
  for (const u of users) {
    const mine = await http(u.cookie, 'GET', '/api/servers')
    for (const s of mine.json?.servers ?? []) if (s.ownerId === u.id) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    for (const b of (await http(u.cookie, 'GET', '/api/bots/mine')).json?.bots ?? []) await http(u.cookie, 'DELETE', `/api/bots/${b.id}`)
    await deleteAccount(u)
  }
}
await finish()
