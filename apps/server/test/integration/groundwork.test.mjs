// 0.7.6 groundwork: time-ordered message IDs (UUIDv7) and history paging
// with old (random) IDs mixed in, and the session cookie cache: 30 seconds
// then, none since 0.9.4.
import crypto from 'node:crypto'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, cookieOf, query, connect, emit, PASSWORD } from './helpers.mjs'

const P = 'it-ground'
await cleanupLeftovers(P)
const users = []
const sockets = []
const send = (socket, channelId, content) => emit(socket, 'message:send', { channelId, content, nonce: crypto.randomUUID() })
// The 48-bit millisecond time at the front of a UUIDv7.
const timeOf = (id) => Number(BigInt(`0x${id.replace(/-/g, '').slice(0, 12)}`))

try {
  const U = await signUp(P, 'u', 'Ula Ground')
  users.push(U)
  const created = (await http(U.cookie, 'POST', '/api/servers', { name: 'Ground Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const s = await connect(U)
  sockets.push(s)
  await emit(s, 'channel:join', { channelId: general })

  // ------------------------------------------------------------ message IDs
  const sent = []
  for (const text of ['first', 'second', 'third']) sent.push((await send(s, general, text)).messageId)
  check('new messages get UUIDv7 IDs', [['7', '7', '7'], true], [sent.map((id) => id[14]), sent.every((id) => /^[89ab]$/.test(id[19]))])
  check('…in the order they were sent', [...sent].sort(), sent)
  const rows = await query(`select id, created_at from messages where id = any($1::uuid[]) order by created_at`, [sent])
  check('…carrying the time they were made', true, rows.every((r) => Math.abs(timeOf(r.id) - r.created_at.getTime()) < 2000))
  const [raw] = await query(`insert into messages (channel_id, author_id, content) values ($1, $2, 'made in SQL') returning id`, [general, U.id])
  check('Postgres makes them too (a row inserted without one)', '7', raw.id[14])

  // ------------------------------------------------------------ paging with old IDs mixed in
  // Messages from before 0.7.6 keep their random IDs: two from "yesterday",
  // and one from today whose random ID sorts before every new one.
  await query(`insert into messages (id, channel_id, author_id, content, created_at) values
    ('ffffffff-ffff-4fff-bfff-ffffffffffff', $1, $2, 'old, high id', now() - interval '1 day'),
    ('00000000-0000-4000-8000-000000000001', $1, $2, 'old, low id', now() - interval '1 day' + interval '1 second')`, [general, U.id])
  const page = (q) => http(U.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages?${q}`).then((r) => r.json)
  const walked = []
  let p = await page('limit=2')
  walked.unshift(...p.messages.map((m) => m.content))
  while (p.hasMore) {
    p = await page(`limit=2&before=${p.messages[0].id}`)
    walked.unshift(...p.messages.map((m) => m.content))
  }
  check('paging back walks every message once, in order, old IDs and new', ['old, high id', 'old, low id', 'first', 'second', 'third', 'made in SQL'],
    walked.filter((c) => c !== 'Welcome' && !/^Welcome/.test(c)))
  const around = await page(`limit=3&around=${sent[1]}`)
  check('around a new one', ['first', 'second', 'third'], around.messages.map((m) => m.content))
  const after = await page(`limit=10&after=00000000-0000-4000-8000-000000000001`)
  check('after an old one: everything since', ['first', 'second', 'third', 'made in SQL'], after.messages.map((m) => m.content))
  check('an unknown cursor', 400, (await http(U.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages?before=${crypto.randomUUID()}`)).status)

  // ------------------------------------------------------------ no session cookie cache (0.9.4)
  // The cache was a copy of the session and the whole account in a cookie,
  // and an answer could set it twice: more header than nginx passes on (4k),
  // so saving a setting came back a 502. The most a theme file can hold made
  // the copy too big by itself.
  const cookies = (res) => res.setCookie.map((c) => c.split('=')[0].replace(/^__(Secure|Host)-/, ''))
  const signedIn = await http(null, 'POST', '/api/auth/sign-in/email', { email: U.email, password: PASSWORD })
  check('signing in sets the session token, and no copy of the session', ['better-auth.session_token'], cookies(signedIn))
  const color = '120 130 140'
  const colors = ['paper', 'sidebar', 'panel', 'surface', 'ink', 'ink-soft', 'muted', 'line', 'edge', 'faint', 'selected', 'hover', 'track', 'accent', 'accent-dark', 'accent-soft', 'accent-ink', 'on-accent', 'wordmark', 'danger', 'danger-soft', 'danger-ink', 'danger-line', 'danger-muted', 'on-danger', 'leave', 'pin', 'mark', 'ok', 'warn']
  const layer = { type: 'radial', color, strength: 55.5, at: [12.5, 37.5], size: 112.5 }
  const most = {
    slandrTheme: 4, name: 'N'.repeat(64), author: 'A'.repeat(64), base: 'dark', // 4: it sets on-danger (0.9.13)
    tokens: { ...Object.fromEntries(colors.map((name) => [name, color])), 'font-display': 'F'.repeat(200), 'font-sans': 'F'.repeat(200) },
    corners: { control: 12.5, card: 22.5, pill: 999, avatar: 37.5 }, glow: { color, strength: 55.5 }, display: { size: 112.5, weight: 700, case: 'upper', tracking: 12.5 },
    backdrop: { layers: [layer, layer, layer], paper: 92.5, sidebar: 82.5, panel: 72.5 },
  }
  const session = cookieOf(signedIn)
  check('the largest theme file is put on', 200, (await http(session, 'PUT', '/api/users/me/theme', most)).status)
  const saved = await http(session, 'POST', '/api/auth/update-user', { density: 'compact' })
  check('saving a setting with it on sets the session token alone, in well under 4k', [200, ['better-auth.session_token'], true], [saved.status, cookies(saved), saved.setCookie.join('').length < 1024])
  const checked = await http(session, 'GET', '/api/auth/get-session?disableCookieCache=true')
  check('checking the session sets nothing', [200, 'compact', []], [checked.status, checked.json?.user?.density, cookies(checked)])

  await http(U.cookie, 'DELETE', `/api/servers/${serverId}`)
} catch (err) {
  check(`suite finished (${String(err).split('\n')[0]})`, true, false)
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
}
await finish()
