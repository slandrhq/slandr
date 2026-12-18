// Lists and objects larger than anything Slandr takes (0.10.0, S17 T4): a request or a socket event carrying one is
// refused before a schema reads it, element by element or key by key (zod 3 makes an issue for every bad one, past its
// `.max()` too), and a socket event's ack says so.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, connect, emit, query } from './helpers.mjs'

const P = 'it-longlist'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Lena Lists')
const sockets = []
try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Long Lists' })).json
  const base = `/api/servers/${created.server.id}`
  const long = Array.from({ length: 20_000 }, () => 1)
  const t0 = performance.now()
  const res = await http(O.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: long })
  const ms = performance.now() - t0
  const size = JSON.stringify(res.json ?? '').length
  check('a list of 20,000 is refused before it’s read, in a short answer', [400, 'LIST_TOO_LONG', true], [res.status, res.json?.code, size < 500])
  console.log(`  (answered in ${ms.toFixed(0)} ms, ${size} bytes)`)
  check('…anywhere in the body, however deep', 'LIST_TOO_LONG', (await http(O.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: [], deep: { deeper: [{ list: long }] } })).json?.code)
  check('a list of what the route takes still reaches it', 200, (await http(O.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: [] })).status)
  const s = await connect(O)
  sockets.push(s)
  await emit(s, 'channel:join', { channelId: created.defaultChannelId })
  const dropped = await emit(s, 'message:send', { channelId: created.defaultChannelId, content: 'with a long list', nonce: crypto.randomUUID(), attachmentIds: long })
  check('a socket event carrying one is refused, its ack told so, and nothing is posted', [false, 'LIST_TOO_LONG', 0], [dropped.success, dropped.code, (await query(`select 1 from messages where content = 'with a long list'`)).length])
  // An object's keys count too (S1): a message's alt texts by a thousand and one ids, and everything in it together
  const keys = (n) => Object.fromEntries(Array.from({ length: n }, () => [crypto.randomUUID(), 'x']))
  const wide = await emit(s, 'message:send', { channelId: created.defaultChannelId, content: 'with many alts', nonce: crypto.randomUUID(), alts: keys(1001) })
  check('an event with an object of 1,001 keys is refused the same way', [false, 'LIST_TOO_LONG'], [wide.success, wide.code])
  // A live event's total is far lower than a body's: 1,000 values, split as the event likes (two objects of 600 here)
  const split = await emit(s, 'message:send', { channelId: created.defaultChannelId, content: 'split', nonce: crypto.randomUUID(), a: keys(600), b: keys(600) })
  check('an event of 1,200 values in objects each under 1,000 keys is refused too', [false, 'LIST_TOO_LONG'], [split.success, split.code])
  check('…and a body too', 'LIST_TOO_LONG', (await http(O.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: [], extra: keys(1001) })).json?.code)
  check('…and many lists each short, past 20,000 together', 'LIST_TOO_LONG', (await http(O.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: [], parts: Array.from({ length: 25 }, () => Array(900).fill(1)) })).json?.code)
  // The largest events the app sends still go through the socket's 64 kB: a plain message of 4,000 characters with ten
  // alt texts of 1,000, every character three bytes in UTF-8; and an encrypted one's 34,000 characters (each refused for
  // its unknown files, not for its size). An event past 64 kB closes its connection.
  const ids = Array.from({ length: 10 }, () => crypto.randomUUID())
  const plainMax = await emit(s, 'message:send', { channelId: created.defaultChannelId, content: '字'.repeat(4000), nonce: crypto.randomUUID(), attachmentIds: ids,
    alts: Object.fromEntries(ids.map((id) => [id, '字'.repeat(1000)])), sensitive: true })
  const sealedMax = await emit(s, 'message:send', { channelId: created.defaultChannelId, content: 'A'.repeat(34_000), e2ee: { epoch: 1 }, nonce: crypto.randomUUID(), attachmentIds: ids })
  check('the largest events the app sends, plain and sealed, are read and answered, the connection kept',
    [true, false, true, false, true], [plainMax.timeout === undefined, plainMax.success === true, sealedMax.timeout === undefined, sealedMax.success === true, s.connected])
  check('…and the connection goes on', true, (await emit(s, 'message:send', { channelId: created.defaultChannelId, content: 'a short one', nonce: crypto.randomUUID() })).success)
} catch (err) {
  check('the suite ran to the end', 'no error', String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const sv of await query(`select id from servers where owner_id = $1`, [O.id])) await http(O.cookie, 'DELETE', `/api/servers/${sv.id}`)
  await deleteAccount(O)
}
await finish()
