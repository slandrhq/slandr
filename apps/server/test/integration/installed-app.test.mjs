// 0.7.1, the installed app, on the server: push subscriptions per device
// and session, push notifications that say who and where but never the
// message, only while you're not using Slandr anywhere, and the manifest.
// A stand-in push service on localhost (allowed outside production) catches
// what's sent and decrypts it with the device's keys.
import http_ from 'node:http'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { BASE, check, finish, cleanupLeftovers, signUp, signIn, deleteAccount, http, query, joinByInvite, connect, emit, sleep, ORIGIN } from './helpers.mjs'

const require = createRequire(createRequire(import.meta.url).resolve('web-push'))
const ece = require('http_ece')

const P = 'it-pwa'
const PORT = 4466
await cleanupLeftovers(P)
const users = []
const sockets = []

// ------------------------------------------------------------ the stand-in push service
const received = []
let answer = 201
const service = http_.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) })
    res.writeHead(answer).end()
  })
})
await new Promise((r) => service.listen(PORT, r))

const b64url = (buf) => Buffer.from(buf).toString('base64url')
/** A device: its keys, and its subscription as a browser would give it. */
function device(name) {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  const auth = crypto.randomBytes(16)
  return {
    ecdh, auth,
    sub: { endpoint: `http://localhost:${PORT}/push/${name}-${crypto.randomUUID()}`, keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth) } },
  }
}
const open = (d, body) => JSON.parse(ece.decrypt(body, { version: 'aes128gcm', privateKey: d.ecdh, authSecret: b64url(d.auth) }).toString('utf8'))
const pushesTo = (d) => received.filter((r) => d.sub.endpoint.endsWith(r.path))
async function waitFor(d, n, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end && pushesTo(d).length < n;) await sleep(50)
  return pushesTo(d)
}

try {
  const O = await signUp(P, 'owner', 'Olive Owner'), M = await signUp(P, 'member', 'Milo Member'), X = await signUp(P, 'other', 'Xia Other')
  users.push(O, M, X)
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Pushers' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  await joinByInvite(O, serverId, M, X)

  // ------------------------------------------------------------ the manifest
  const manifest = await fetch(`${BASE}/api/instance/manifest.webmanifest`)
  const m = await manifest.json()
  const name = new URL(ORIGIN).hostname // the instance is named for its domain
  check('the manifest is public, as a manifest', [200, 'application/manifest+json'], [manifest.status, manifest.headers.get('content-type')?.split(';')[0]])
  check('the app is named after the instance', [name, name, '/', '/', 'standalone'], [m.name, m.short_name, m.id, m.scope, m.display])
  check('it has maskable icons', 2, m.icons.filter((i) => i.purpose === 'maskable').length)
  check('its own icon is the mark alone (0.9.3)', ['/icon-mark-192.png', '/icon-mark-512.png'], m.icons.filter((i) => i.purpose === 'any').map((i) => i.src))
  // The dashboard's (Home's until 0.9.19): named in the words people read, its address kept
  check('and a shortcut to the dashboard, named Dashboard, at /home', [['Dashboard', 'Dashboard', 'What’s new, your messages, friends and servers']],
    m.shortcuts.filter((s) => s.url === '/home').map((s) => [s.name, s.short_name, s.description]))

  // ------------------------------------------------------------ subscribing
  const key = await http(M.cookie, 'GET', '/api/push/key')
  check('the public key, signed in', [200, 87], [key.status, key.json?.publicKey?.length])
  check('not signed out', 401, (await http(null, 'GET', '/api/push/key')).status)
  check('the same key every time', key.json.publicKey, (await http(O.cookie, 'GET', '/api/push/key')).json.publicKey)

  const phone = device('m-phone')
  check('subscribing needs a sign-in', 401, (await http(null, 'POST', '/api/push/subscriptions', phone.sub)).status)
  check('only a browser’s push service', 400, (await http(M.cookie, 'POST', '/api/push/subscriptions', { ...phone.sub, endpoint: 'https://example.com/push/1' })).status)
  check('not a machine on this network', 400, (await http(M.cookie, 'POST', '/api/push/subscriptions', { ...phone.sub, endpoint: 'https://10.0.0.5/push' })).status)
  check('keys are required', 400, (await http(M.cookie, 'POST', '/api/push/subscriptions', { endpoint: phone.sub.endpoint })).status)
  check('turning push on', 204, (await http(M.cookie, 'POST', '/api/push/subscriptions', phone.sub)).status)
  check('again is fine', 204, (await http(M.cookie, 'POST', '/api/push/subscriptions', phone.sub)).status)
  check('one row for it', 1, (await query(`select 1 from push_subscriptions where endpoint = $1`, [phone.sub.endpoint])).length)
  check('this session sees it on', true, (await http(M.cookie, 'POST', '/api/push/subscriptions/check', { endpoint: phone.sub.endpoint })).json?.on)
  const M2 = await signIn(M.email)
  check('another session of the same account doesn’t', false, (await http(M2.cookie, 'POST', '/api/push/subscriptions/check', { endpoint: phone.sub.endpoint })).json?.on)

  // ------------------------------------------------------------ who and where, never what
  const oS = await connect(O)
  sockets.push(oS)
  await emit(oS, 'channel:join', { channelId: general })
  const secret = `The secret plan ${crypto.randomUUID()}`
  await emit(oS, 'message:send', { channelId: general, content: `<@${M.id}> ${secret}`, nonce: crypto.randomUUID() })
  let got = await waitFor(phone, 1)
  check('a mention reaches the phone while they’re away', 1, got.length)
  const push = got[0] && open(phone, got[0].body)
  check('it says who and where', ['Olive Owner mentioned you in #chat', 'Pushers', `/channels/${serverId}/${general}`, general],
    [push?.title, push?.body, push?.url, push?.tag])
  check('never the message', false, got[0].body.includes(Buffer.from('secret')) || JSON.stringify(push).includes('secret'))
  check('sent with VAPID, urgent, kept a day, one topic per channel',
    [true, 'high', '86400', general.replace(/-/g, '')],
    [/^vapid t=.+, k=.+/.test(got[0].headers.authorization ?? ''), got[0].headers.urgency, got[0].headers.ttl, got[0].headers.topic])

  await emit(oS, 'message:send', { channelId: general, content: 'No mention here', nonce: crypto.randomUUID() })
  await sleep(500)
  check('at Mentions (the default), other messages don’t push', 1, pushesTo(phone).length)

  // ------------------------------------------------------------ not while they're using Slandr
  const mS = await connect(M)
  sockets.push(mS)
  await sleep(200)
  await emit(oS, 'message:send', { channelId: general, content: `<@${M.id}> are you there?`, nonce: crypto.randomUUID() })
  await sleep(600)
  check('not while a tab is open and in use', 1, pushesTo(phone).length)
  mS.emit('presence:idle')
  await sleep(200)
  await emit(oS, 'message:send', { channelId: general, content: `<@${M.id}> now?`, nonce: crypto.randomUUID() })
  got = await waitFor(phone, 2)
  check('but once every tab is idle, it pushes', 2, got.length)
  mS.disconnect()
  await sleep(200)

  // ------------------------------------------------------------ threads and DMs
  const parent = await emit(oS, 'message:send', { channelId: general, content: 'Thread start', nonce: crypto.randomUUID() })
  const mS2 = await connect(M)
  await emit(mS2, 'channel:join', { channelId: general })
  await emit(mS2, 'message:send', { channelId: general, content: 'Following now', parentId: parent.messageId, nonce: crypto.randomUUID() })
  mS2.disconnect()
  await sleep(200)
  await emit(oS, 'message:send', { channelId: general, content: 'A reply in the thread', parentId: parent.messageId, nonce: crypto.randomUUID() })
  got = await waitFor(phone, 3)
  const reply = got[2] && open(phone, got[2].body)
  check('a thread reply, to its followers', ['Olive Owner replied in a thread in #chat', `/channels/${serverId}/${general}?thread=${parent.messageId}`],
    [reply?.title, reply?.url])

  const dm = (await http(O.cookie, 'POST', '/api/dms', { userId: M.id })).json
  const dmId = dm.channelId ?? dm.channel?.id ?? dm.id
  await emit(oS, 'channel:join', { channelId: dmId })
  await emit(oS, 'message:send', { channelId: dmId, content: `Psst ${secret}`, nonce: crypto.randomUUID() })
  got = await waitFor(phone, 4)
  const dmPush = got[3] && open(phone, got[3].body)
  check('a direct message', ['New message from Olive Owner', 'Direct message', `/dms/${dmId}`], [dmPush?.title, dmPush?.body, dmPush?.url])
  check('…never its text either', false, JSON.stringify(dmPush).includes('Psst'))

  // ------------------------------------------------------------ a test, and a device that's gone
  check('a test push needs push on here', 404, (await http(M2.cookie, 'POST', '/api/push/test', { endpoint: phone.sub.endpoint })).status)
  check('a test push', 204, (await http(M.cookie, 'POST', '/api/push/test', { endpoint: phone.sub.endpoint })).status)
  got = await waitFor(phone, 5)
  check('…arrives', 'Notifications work', got[4] && open(phone, got[4].body).title)
  answer = 410
  await emit(oS, 'message:send', { channelId: general, content: `<@${M.id}> hello?`, nonce: crypto.randomUUID() })
  await waitFor(phone, 6)
  await sleep(300)
  check('a push service saying it’s gone removes the subscription', 0, (await query(`select 1 from push_subscriptions where endpoint = $1`, [phone.sub.endpoint])).length)
  answer = 201

  // ------------------------------------------------------------ turning it off, signing out
  const laptop = device('m-laptop')
  await http(M.cookie, 'POST', '/api/push/subscriptions', laptop.sub)
  check('someone else can’t turn yours off', 1, (await http(X.cookie, 'DELETE', '/api/push/subscriptions', { endpoint: laptop.sub.endpoint }), await query(`select 1 from push_subscriptions where endpoint = $1`, [laptop.sub.endpoint])).length)
  check('turning it off', 204, (await http(M.cookie, 'DELETE', '/api/push/subscriptions', { endpoint: laptop.sub.endpoint })).status)
  check('…removes it', 0, (await query(`select 1 from push_subscriptions where endpoint = $1`, [laptop.sub.endpoint])).length)
  const tablet = device('m-tablet')
  await http(M2.cookie, 'POST', '/api/push/subscriptions', tablet.sub)
  await http(M2.cookie, 'POST', '/api/auth/sign-out', {})
  check('signing that session out stops push to it', 0, (await query(`select 1 from push_subscriptions where endpoint = $1`, [tablet.sub.endpoint])).length)
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
  service.close()
}
await finish()
