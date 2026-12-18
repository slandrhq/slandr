// 0.9.2: outgoing webhooks. Server settings → Webhooks (Manage server): the
// instance calls an address when something happens in the server, signed,
// from a queue, and only to addresses out on the internet (this machine by
// 127.0.0.1 is allowed outside production, so the receiver below can listen).
import { createServer } from 'node:http'
import { createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, connect, emit, joinByInvite, sleep, REPO, envVar } from './helpers.mjs'

const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')

const P = 'it-outhooks'
await cleanupLeftovers(P)
const users = []
const sockets = []

// What a receiver is: an HTTP server that notes each call and answers as told.
const calls = []
let answer = 200
const receiver = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    calls.push({ path: req.url, headers: req.headers, body, at: Date.now() })
    if (answer === 302) res.writeHead(302, { Location: 'http://127.0.0.1:1/elsewhere' })
    else res.writeHead(answer)
    res.end('ok')
  })
})
await new Promise((r) => receiver.listen(0, '127.0.0.1', r))
const HOOK_URL = `http://127.0.0.1:${receiver.address().port}/hook`
/** The calls of one event, once they've had time to leave the queue. */
const heard = async (event, ms = 2500) => {
  const until = Date.now() + ms
  while (Date.now() < until && !calls.some((c) => c.headers['x-slandr-event'] === event)) await sleep(150)
  return calls.filter((c) => c.headers['x-slandr-event'] === event)
}
/** Whether a call carrying this text arrives. */
const arrives = async (text, ms = 3000) => {
  const until = Date.now() + ms
  while (Date.now() < until && !calls.some((c) => c.body.includes(text))) await sleep(150)
  return calls.some((c) => c.body.includes(text))
}
const signed = (secret, call) => call.headers['x-slandr-signature'] === `v1=${createHmac('sha256', secret).update(`${call.headers['x-slandr-timestamp']}.${call.body}`).digest('hex')}`

try {
  const A = await signUp(P, 'a', 'Ava Owner')
  const C = await signUp(P, 'c', 'Cy Member', { host: false })
  const D = await signUp(P, 'd', 'Di Late', { host: false })
  users.push(A, C, D)
  const created = (await http(A.cookie, 'POST', '/api/servers', { name: 'Out Land' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  await joinByInvite(A, serverId, C)
  const other = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'other', type: 'text' })).json.channel.id
  const base = `/api/servers/${serverId}/outgoing-webhooks`
  const all = ['message.posted', 'message.edited', 'message.deleted', 'member.joined', 'member.left', 'channel.created']

  // ------------------------------------------------------------ who, and where it may call
  check('listing takes Manage server', 403, (await http(C.cookie, 'GET', base)).status)
  check('none yet, ten allowed', [[], 10], await http(A.cookie, 'GET', base).then((r) => [r.json.webhooks, r.json.limit]))
  const make = (url, extra = {}) => http(A.cookie, 'POST', base, { name: 'Dash', url, events: all, channelIds: [general], ...extra })
  check('not over plain HTTP', 400, (await make('http://example.com/hook')).status)
  check('not a private address', 400, (await make('https://10.0.0.5/hook')).status)
  check('not the cloud metadata address', 400, (await make('https://169.254.169.254/latest')).status)
  check('not a private address written as IPv6', 400, (await make('https://[::ffff:192.168.1.1]/hook')).status)
  check('not this machine by its IPv6 name', 400, (await make('https://[::1]/hook')).status)
  // (1.0.0, review B N1: 6to4 carrying a private IPv4, SIIT, site-local, discard, Teredo)
  check('not an IPv6 form that carries or names private space', [400, 400, 400, 400, 400, 400], await Promise.all(
    ['2002:7f00:1::1', '2002:a9fe:a9fe::1', '::ffff:0:7f00:1', 'fec0::1', '100::1', '2001::1'].map((a) => make(`https://[${a}]/hook`).then((r) => r.status))))
  check('no sign-in in the address', 400, (await make('https://user:pw@example.com/hook')).status)
  check('not something that isn\'t an address', 400, (await make('ftp://example.com')).status)
  check('an event is needed', 400, (await make(HOOK_URL, { events: [] })).status)
  check('only events that exist', 400, (await make(HOOK_URL, { events: ['server.exploded'] })).status)
  check('only this server\'s channels', 400, (await make(HOOK_URL, { channelIds: ['00000000-0000-4000-8000-000000000000'] })).status)

  const made = await make(HOOK_URL)
  check('one is made, with its secret', [201, true, true], [made.status, made.json?.secret?.startsWith('whsec_'), made.json?.webhook?.enabled])
  const hook = made.json.webhook
  let secret = made.json.secret
  check('the list never has the secret, and it isn\'t stored readable', [undefined, false],
    [(await http(A.cookie, 'GET', base)).json.webhooks[0].secret, (await query(`select secret from outgoing_webhooks where id = $1`, [hook.id]))[0].secret.includes(secret)])

  // ------------------------------------------------------------ messages
  const as = await connect(A)
  sockets.push(as)
  const say = (channelId, content) => emit(as, 'message:send', { channelId, content, nonce: crypto.randomUUID() })
  await emit(as, 'channel:join', { channelId: general })
  await emit(as, 'channel:join', { channelId: other })
  const sent = await say(general, 'Glue-up done')
  const [first] = await heard('message.posted')
  const body = first ? JSON.parse(first.body) : {}
  check('a message in a ticked channel is called out', [1, 'message.posted', serverId, 'Glue-up done', 'Ava Owner', general],
    [body.version, body.event, body.serverId, body.data?.message?.content, body.data?.message?.author?.name, body.data?.message?.channelId])
  check('…signed with the secret, with its event and delivery ids', [true, true, body.id],
    [!!first && signed(secret, first), Math.abs(Date.now() / 1000 - Number(first?.headers['x-slandr-timestamp'])) < 30, first?.headers['x-slandr-delivery']])
  check('…and a wrong secret doesn\'t verify', false, !!first && signed('whsec_wrong', first))
  await say(other, 'Not for the dashboard')
  await sleep(1800)
  check('a message in a channel that isn\'t ticked stays home', 1, calls.filter((c) => c.headers['x-slandr-event'] === 'message.posted').length)

  await http(A.cookie, 'PATCH', `/api/servers/${serverId}/channels/${general}/messages/${sent.messageId}`, { content: 'Glue-up done, clamps on' })
  check('an edit is called out', 'Glue-up done, clamps on', await heard('message.edited').then(([c]) => c && JSON.parse(c.body).data.message.content))
  await http(A.cookie, 'DELETE', `/api/servers/${serverId}/channels/${general}/messages/${sent.messageId}`)
  check('a delete is called out, by id', sent.messageId, await heard('message.deleted').then(([c]) => c && JSON.parse(c.body).data.message.id))

  // ------------------------------------------------------------ members and channels
  await joinByInvite(A, serverId, D)
  check('someone joining is called out', 'Di Late', await heard('member.joined').then(([c]) => c && JSON.parse(c.body).data.member.name))
  await http(D.cookie, 'DELETE', `/api/servers/${serverId}/leave`)
  check('someone leaving is called out', D.id, await heard('member.left').then(([c]) => c && JSON.parse(c.body).data.member.id))
  await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'hush', type: 'text', isPrivate: true })
  const pub = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'plaza', type: 'text' })).json.channel.id
  await heard('channel.created')
  await sleep(1500)
  check('a public channel being made is called out; a private one isn\'t', ['plaza'], calls.filter((c) => c.headers['x-slandr-event'] === 'channel.created').map((c) => JSON.parse(c.body).data.channel.name))
  check('…the private one never left', false, calls.some((c) => c.body.includes('hush')))

  // ------------------------------------------------------------ private channels
  await http(A.cookie, 'PATCH', `/api/servers/${serverId}/channels/${general}`, { isPrivate: true })
  await sleep(300)
  const before = calls.length
  await say(general, 'After it turned private')
  await sleep(1800)
  // (1.0.0: a channel's messages go while the person who answers for the webhook can see it; here its maker, the owner)
  check('a ticked channel that turns private keeps sending while whoever answers for the webhook sees it', true, calls.slice(before).some((c) => c.body.includes('After it turned private')))
  const reticked = await http(A.cookie, 'PATCH', `${base}/${hook.id}`, { channelIds: [general, pub] })
  check('ticked again by someone who sees it, it\'s noted as private', [200, [general]], [reticked.status, (await query(`select private_ids from outgoing_webhooks where id = $1`, [hook.id]))[0].private_ids])
  await say(general, 'Private, and ticked')
  check('…and sends again', true, await arrives('Private, and ticked'))
  // A manager who can't see the private channel: Manage server without Manage channels.
  const role = (await http(A.cookie, 'POST', `/api/servers/${serverId}/roles`, { name: 'Clerk', permissions: String((1n << 12n) | 1n) })).json.role
  if (role) await http(A.cookie, 'PUT', `/api/servers/${serverId}/roles/${role.id}/members/${C.id}`)
  const cList = await http(C.cookie, 'GET', base)
  if (cList.status === 200) {
    check('a manager who can\'t see a private channel sees it counted, not named', [[pub], 1], [cList.json.webhooks[0].channelIds, cList.json.webhooks[0].hiddenChannels])
    // (fix round 3: while it ticks a channel they can't see, saving its channels is refused outright, 403)
    check('…can\'t tick it', 403, (await http(C.cookie, 'PATCH', `${base}/${hook.id}`, { channelIds: [general] })).status)
    check('…and saving what they see is refused, leaving it ticked', [403, true], await http(C.cookie, 'PATCH', `${base}/${hook.id}`, { channelIds: [pub] }).then(async (r) =>
      [r.status, (await query(`select channel_ids from outgoing_webhooks where id = $1`, [hook.id]))[0].channel_ids.includes(general)]))
  } else check('a role with Manage server could be made for the test', 200, cList.status)

  // ------------------------------------------------------------ private categories (1.0.0)
  // A channel made in a private category, or moved into one, is as private as the category. Before, it was stored as
  // public: its making was called out, a manager who couldn't see it could tick it, its messages left, and someone
  // who had it open while it was public kept getting its messages.
  const vault = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'vault', type: 'category', isPrivate: true })).json.channel.id
  const porch = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'porch', type: 'text' })).json.channel.id
  const porchOrder = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'porch-two', type: 'text' })).json.channel.id
  await http(A.cookie, 'PATCH', `${base}/${hook.id}`, { channelIds: [general, pub, porch] })
  const cs = await connect(C)
  sockets.push(cs)
  check('a manager opens a public channel', true, (await emit(cs, 'channel:join', { channelId: porch })).success)
  await emit(as, 'channel:join', { channelId: porch })
  await sleep(1500)
  calls.length = 0
  const vaultMade = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'vault-made', type: 'text', parentId: vault })).json.channel.id
  await http(A.cookie, 'PATCH', `/api/servers/${serverId}/channels/${porch}`, { parentId: vault })
  const order = (await http(A.cookie, 'GET', `/api/servers/${serverId}/channels`)).json.channels.map((c) => c.id)
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/channels/order`, { channelIds: order, parents: { [porchOrder]: vault } })
  check('made in a private category, or moved into one (either way), a channel is private',
    [true, true, true], await query(`select id, is_private from channels where id = any($1)`, [[vaultMade, porch, porchOrder]]).then((rows) => [vaultMade, porch, porchOrder].map((id) => rows.find((r) => r.id === id)?.is_private)))
  await sleep(1500)
  check('…its making isn\'t called out', false, calls.some((c) => c.body.includes('vault-made')))
  const peek = await http(C.cookie, 'POST', base, { name: 'Peek', url: HOOK_URL, events: ['message.posted'], channelIds: [porchOrder] })
  if (peek.json?.webhook) await http(A.cookie, 'DELETE', `${base}/${peek.json.webhook.id}`)
  check('…a manager who can\'t see them can\'t tick them', [403, 403, 400], [
    (await http(C.cookie, 'PATCH', `${base}/${hook.id}`, { channelIds: [vaultMade] })).status,
    (await http(C.cookie, 'PATCH', `${base}/${hook.id}`, { channelIds: [porch] })).status, peek.status])
  const cSees = (await http(C.cookie, 'GET', base)).json.webhooks.find((w) => w.id === hook.id)
  check('…sees the one ticked while it was public counted, not named', [false, 2], [cSees.channelIds.includes(porch), cSees.hiddenChannels])
  check('…and saving what they see is refused, leaving it ticked', [403, true], await http(C.cookie, 'PATCH', `${base}/${hook.id}`, { channelIds: cSees.channelIds }).then(async (r) =>
    [r.status, (await query(`select channel_ids from outgoing_webhooks where id = $1`, [hook.id]))[0].channel_ids.includes(porch)]))
  cs.received.messages.length = 0
  await say(porch, 'Porch, behind the door')
  await sleep(1800)
  check('…a ticked channel moved into a private category sends while whoever answers for the webhook (the owner) can see it', true, calls.some((c) => c.body.includes('Porch, behind the door')))
  check('…and whoever had it open and can\'t see it now stops getting its messages', [], cs.received.messages.map((m) => m.content))

  // ------------------------------------------------------------ who answers for a webhook (1.0.0, fix round 2)
  // One person answers for each webhook: whoever made it, or last changed its address or ticks. It sends a channel's
  // events only while they can see the channel, and nothing once they're out of the server. Before: a manager who
  // couldn't see a ticked channel could point the webhook at their own address; one member's channel ban stopped
  // everyone's webhook on that channel without a word; a maker who lost access, or was banned, kept getting it.
  check('a manager who can\'t see a ticked channel can\'t point the webhook elsewhere, or reset its secret (review B, B1)', [403, 403, HOOK_URL],
    [(await http(C.cookie, 'PATCH', `${base}/${hook.id}`, { url: `${HOOK_URL}?moved` })).status, (await http(C.cookie, 'POST', `${base}/${hook.id}/secret`)).status,
      (await query(`select url from outgoing_webhooks where id = $1`, [hook.id]))[0].url])
  // Fix round 3: whoever chose the address answers for a webhook (read 2 S1), and as decided: someone who can't see
  // a channel it ticks can't change its channels in any form, its address or its secret, or turn it on (403). The
  // clerk can't see #general (private) or #porch (in a private category); the webhook ticks those and #plaza. Before
  // (fix2): channel saves were 200 and made the clerk answer for it, so #general and #porch stopped with a "Not sent" line.
  {
    const same = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join()
    const row = async (id = hook.id) => (await query(`select created_by, channel_ids, url, secret, enabled, name from outgoing_webhooks where id = $1`, [id]))[0]
    const was = await row()
    const cHook = (await http(C.cookie, 'GET', base)).json.webhooks.find((w) => w.id === hook.id)
    const cTry = (body) => http(C.cookie, 'PATCH', `${base}/${hook.id}`, body).then((r) => r.status)
    const offByClerk = await cTry({ enabled: false })
    const tries = [
      await cTry({ channelIds: [...cHook.channelIds, other] }),
      await cTry({ channelIds: cHook.channelIds.filter((id) => id !== pub) }),
      await cTry({ name: cHook.name, url: cHook.url, events: cHook.events, channelIds: cHook.channelIds }),
      await cTry({ url: `${HOOK_URL}?clerk` }),
      (await http(C.cookie, 'POST', `${base}/${hook.id}/secret`)).status,
      await cTry({ enabled: true }),
    ]
    check('a manager who can\'t see a ticked channel is refused: add, remove, the form\'s save, address, secret, turning it on (fix round 3)', [403, 403, 403, 403, 403, 403], tries)
    const after = await row()
    check('…and nothing moved: who answers, the channels, the address, the secret', [A.id, true, true, true],
      [after.created_by, same(after.channel_ids, was.channel_ids), after.url === was.url, after.secret === was.secret])
    const refusal = await http(C.cookie, 'PATCH', `${base}/${hook.id}`, { channelIds: cHook.channelIds })
    check('…saying why', 'This webhook sends messages from channels you can’t see, so only someone who can see them can change its address, channels or secret, or turn it back on.', refusal.json?.message)
    check('…but may turn it off, which moves nobody (fix round 3)', [200, false, A.id], [offByClerk, after.enabled, after.created_by])
    const renamed = await cTry({ name: 'Dash renamed' })
    check('…and rename it, which moves nobody', [200, 'Dash renamed', A.id], [renamed, (await row()).name, (await row()).created_by])
    await http(A.cookie, 'PATCH', `${base}/${hook.id}`, { name: 'Dash', enabled: true })
    await say(general, 'Staff, after the refusals')
    check('…and the hidden channel still reaches the owner\'s address', true, await arrives('Staff, after the refusals') && calls.some((c) => c.path === '/hook' && c.body.includes('Staff, after the refusals')))
    const doomed = (await http(A.cookie, 'POST', base, { name: 'Doomed', url: HOOK_URL, events: ['message.posted'], channelIds: [general, pub] })).json.webhook
    check('…and may delete one, which stops it (fix round 3)', [204, 0], [(await http(C.cookie, 'DELETE', `${base}/${doomed.id}`)).status,
      (await query(`select count(*)::int as n from outgoing_webhooks where id = $1`, [doomed.id]))[0].n])
    // A manager who can see every ticked channel (an Administrator) may do each, and answers for it where fix2 says
    const E = await signUp(P, 'e', 'Eli Admin', { host: false })
    users.push(E)
    await joinByInvite(A, serverId, E)
    const admins = (await http(A.cookie, 'POST', `/api/servers/${serverId}/roles`, { name: 'Admins', permissions: String(1n << 15n) })).json.role
    await http(A.cookie, 'PUT', `/api/servers/${serverId}/roles/${admins.id}/members/${E.id}`)
    const eTry = async (body) => { const r = await http(E.cookie, 'PATCH', `${base}/${hook.id}`, body); return [r.status, (await row()).created_by === E.id] }
    const back = () => http(A.cookie, 'PATCH', `${base}/${hook.id}`, { url: HOOK_URL, channelIds: was.channel_ids, enabled: true })
    const eSees = (await http(E.cookie, 'GET', base)).json.webhooks.find((w) => w.id === hook.id)
    const eDid = []
    eDid.push(await eTry({ channelIds: [...was.channel_ids, other] })); await back()
    eDid.push(await eTry({ channelIds: was.channel_ids.filter((id) => id !== pub) })); await back()
    eDid.push(await eTry({ name: eSees.name, url: eSees.url, events: eSees.events, channelIds: eSees.channelIds }))
    eDid.push(await eTry({ url: `${HOOK_URL}?admin` })); await back()
    const eReset = await http(E.cookie, 'POST', `${base}/${hook.id}/secret`)
    eDid.push([eReset.status, (await row()).created_by === E.id])
    await http(A.cookie, 'PATCH', `${base}/${hook.id}`, { enabled: false })
    eDid.push(await eTry({ enabled: true }))
    check('…while one who sees every channel may do each, and answers for it only after giving it an address (fix round 3, read 2 S1)',
      [[200, false], [200, false], [200, false], [200, true], [200, false], [200, false]], [eDid[0], eDid[1], eDid[2], eDid[3], eDid[4], eDid[5]])
    await back()
    secret = eReset.json?.secret ?? secret
    check('(the owner answers for it again; the admin saw every channel)', [A.id, 0], [(await row()).created_by, eSees.hiddenChannels])
    // A ticked channel deleted is no tick (read 2 B1): before, it counted as one nobody could see, so nobody could
    // change the address or reset the secret, and no save could drop it
    const brief = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'brief', type: 'text' })).json.channel.id
    const gone = (await http(A.cookie, 'POST', base, { name: 'Ticks gone', url: HOOK_URL, events: ['message.posted'], channelIds: [brief, pub] })).json.webhook
    await http(A.cookie, 'DELETE', `/api/servers/${serverId}/channels/${brief}`)
    const goneUrl = await http(A.cookie, 'PATCH', `${base}/${gone.id}`, { url: `${HOOK_URL}?gone` })
    const goneSecret = await http(A.cookie, 'POST', `${base}/${gone.id}/secret`)
    check('a ticked channel deleted leaves the ticks, and the owner can still change the address and reset the secret (read 2 B1)',
      [[pub], 0, 200, 200], [(await row(gone.id)).channel_ids, (await http(A.cookie, 'GET', base)).json.webhooks.find((w) => w.id === gone.id).hiddenChannels, goneUrl.status, goneSecret.status])
    // …and one stored before this release (on upgrade) is passed over too, and a save drops it
    await query(`update outgoing_webhooks set channel_ids = channel_ids || '{00000000-0000-4000-8000-0000000000b1}'::uuid[] where id = $1`, [gone.id])
    check('…one already stored is passed over, and saving no channels empties the list', [200, 200, []], [
      (await http(A.cookie, 'PATCH', `${base}/${gone.id}`, { url: HOOK_URL })).status, (await http(A.cookie, 'PATCH', `${base}/${gone.id}`, { channelIds: [] })).status, (await row(gone.id)).channel_ids])
    await http(A.cookie, 'DELETE', `${base}/${gone.id}`)
    // Through the API in one request: on again with an address, the same one included (read 2 S3)
    const eHook = (await http(E.cookie, 'POST', base, { name: 'Eli feed', url: `${HOOK_URL}?eli`, events: ['message.posted'], channelIds: [pub] })).json.webhook
    await http(E.cookie, 'DELETE', `/api/servers/${serverId}/leave`)
    const eOff = (await http(A.cookie, 'GET', base)).json.webhooks.find((w) => w.id === eHook.id)
    const eBack = await http(A.cookie, 'PATCH', `${base}/${eHook.id}`, { enabled: true, url: `${HOOK_URL}?eli` })
    check('…turned back on with its address in the same request, the same one included, whoever gave it answers for it (read 2 S3)',
      [false, 200, true, A.id], [eOff?.enabled, eBack.status, eBack.json?.webhook?.enabled, (await row(eHook.id)).created_by])
    await http(A.cookie, 'DELETE', `${base}/${eHook.id}`)
  }
  const CLERK_URL = HOOK_URL.replace(/\/hook$/, '/clerk')
  const clerk = await http(C.cookie, 'POST', base, { name: 'Clerk feed', url: CLERK_URL, events: ['message.posted', 'channel.updated', 'member.left'], channelIds: [pub, other] })
  check('a manager makes their own, and answers for it', [201, C.id], [clerk.status, clerk.json?.webhook && (await query(`select created_by from outgoing_webhooks where id = $1`, [clerk.json.webhook.id]))[0].created_by])
  const clerkId = clerk.json?.webhook?.id
  const at = (path, text) => calls.some((c) => c.path.startsWith(path) && c.body.includes(text))
  await say(pub, 'Plaza, all welcome')
  await sleep(1800)
  check('…a public channel\'s message reaches both', [true, true], [at('/hook', 'Plaza, all welcome'), at('/clerk', 'Plaza, all welcome')])
  // A moderator keeps one person (the clerk) out of #plaza: an everyday channel ban
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/channels/${pub}/permissions/user/${C.id}`, { allow: '0', deny: '1' })
  await say(pub, 'Plaza, one banned')
  await sleep(2000)
  check('one member kept out of a channel doesn\'t stop the owner\'s webhook there (review B, B2)', true, at('/hook', 'Plaza, one banned'))
  check('…but the webhook that person answers for stops sending it (B3)', false, at('/clerk', 'Plaza, one banned'))
  const notSeenLine = 'Not sent: the person responsible for this webhook can’t see #plaza'
  check('…and says so in its deliveries, to someone who can see the channel', true,
    (await http(A.cookie, 'GET', `${base}/${clerkId}/deliveries`)).json.deliveries?.some((d) => d.error === notSeenLine && !d.ok))
  check('…not to the one who can\'t', [200, false], await http(C.cookie, 'GET', `${base}/${clerkId}/deliveries`).then((r) => [r.status, r.json.deliveries.some((d) => /plaza/.test(d.error ?? ''))]))
  await say(pub, 'Plaza, again')
  await sleep(1500)
  check('…once an hour, not per message', 1, (await query(`select count(*)::int as n from webhook_deliveries where webhook_id = $1 and error like 'unseen:%'`, [clerkId]))[0].n)
  await say(other, 'Other, still seen')
  check('…while channels they see keep sending', true, await arrives('Other, still seen'))

  // A server whose @everyone has no View (the "verified role" setup): a channel shown only by a role's grant (read 1, B2)
  const vs = (await http(A.cookie, 'POST', '/api/servers', { name: 'Verified Land' })).json.server.id
  await joinByInvite(A, vs, C)
  const ev = (await query(`select id, permissions from roles where server_id = $1 and position = 0`, [vs]))[0]
  await http(A.cookie, 'PATCH', `/api/servers/${vs}/roles/${ev.id}`, { permissions: String(BigInt(ev.permissions) & ~1n) })
  const seers = (await http(A.cookie, 'POST', `/api/servers/${vs}/roles`, { name: 'Seers', permissions: String(1n | 2n) })).json.role
  const hooker = (await http(A.cookie, 'POST', `/api/servers/${vs}/roles`, { name: 'Hooks', permissions: String(1n << 12n) })).json.role
  await http(A.cookie, 'PUT', `/api/servers/${vs}/roles/${hooker.id}/members/${C.id}`)
  const vHook = (await http(C.cookie, 'POST', `/api/servers/${vs}/outgoing-webhooks`, { name: 'Verified feed', url: CLERK_URL.replace('/clerk', '/verified'), events: ['message.posted', 'channel.created'], channelIds: [] })).json
  const granted = (await http(A.cookie, 'POST', `/api/servers/${vs}/channels`, { name: 'granted-only', type: 'text' })).json.channel.id
  await http(A.cookie, 'PUT', `/api/servers/${vs}/channels/${granted}/permissions/role/${seers.id}`, { allow: '1', deny: '0' })
  const ownerFeed = await http(A.cookie, 'POST', `/api/servers/${vs}/outgoing-webhooks`, { name: 'Owner feed', url: HOOK_URL.replace('/hook', '/vowner'), events: ['message.posted'], channelIds: [granted] })
  const vTick = vHook.webhook ? (await http(C.cookie, 'PATCH', `/api/servers/${vs}/outgoing-webhooks/${vHook.webhook.id}`, { channelIds: [granted] })).status : 0
  await emit(as, 'channel:join', { channelId: granted })
  await say(granted, 'Granted, for seers')
  await sleep(2000)
  check('a channel opened only by a role grant: a manager who can\'t see it can\'t tick it, hears nothing of it, gets none of it', [404, 400, false, false],
    [(await http(C.cookie, 'GET', `/api/servers/${vs}/channels/${granted}`)).status, vTick, at('/verified', 'granted-only'), at('/verified', 'Granted, for seers')])
  check('…while the owner\'s webhook that ticks it gets its message', [201, true], [ownerFeed.status, at('/vowner', 'Granted, for seers')])
  await http(A.cookie, 'DELETE', `/api/servers/${vs}`)

  // The clerk is banned: their webhook stops, says why, and nothing more reaches them
  const leftBefore = calls.filter((c) => c.path.startsWith('/clerk')).length
  check('(the clerk is banned)', 204, (await http(A.cookie, 'PUT', `/api/servers/${serverId}/bans/${C.id}`, {})).status)
  await say(other, 'Other, after the ban')
  await say(pub, 'Plaza, after the ban')
  await sleep(2000)
  check('a webhook whose person was banned sends nothing more, not even their leaving (B3)', [0, true], [calls.filter((c) => c.path.startsWith('/clerk')).length - leftBefore, at('/hook', 'Plaza, after the ban')])
  const clerkNow = (await http(A.cookie, 'GET', base)).json.webhooks.find((w) => w.id === clerkId)
  check('…it\'s turned off, and the list says why', [false, true], [clerkNow?.enabled, /gone from this server/.test(clerkNow?.disabledReason ?? '')])
  // Turned back on only with an address given (read 2 S3: before, it went on calling the banned clerk's)
  const bare = await http(A.cookie, 'PATCH', `${base}/${clerkId}`, { enabled: true })
  check('…can\'t be turned back on without an address', [400, 'Nobody answers for it: whoever gave it its address is gone from this server. To turn it back on, give it an address yourself.', false],
    [bare.status, bare.json?.message, (await query(`select enabled from outgoing_webhooks where id = $1`, [clerkId]))[0].enabled])
  // The app's way: Edit, a new address (then the reason goes), then Turn back on
  const readdressed = await http(A.cookie, 'PATCH', `${base}/${clerkId}`, { url: `${CLERK_URL}?taken` })
  check('…given a new address, whoever gave it answers for it, and it says only that it\'s off', [200, false, null, A.id],
    [readdressed.status, readdressed.json?.webhook?.enabled, readdressed.json?.webhook?.disabledReason, (await query(`select created_by from outgoing_webhooks where id = $1`, [clerkId]))[0].created_by])
  const taken = await http(A.cookie, 'PATCH', `${base}/${clerkId}`, { enabled: true })
  check('…then turned back on', [200, true, A.id], [taken.status, taken.json?.webhook?.enabled, (await query(`select created_by from outgoing_webhooks where id = $1`, [clerkId]))[0].created_by])
  await say(pub, 'Plaza, taken over')
  check('…and it sends again, what they can see', true, await arrives('Plaza, taken over') && at('/clerk', 'Plaza, taken over'))
  await http(A.cookie, 'DELETE', `${base}/${clerkId}`)

  // ------------------------------------------------------------ a test call, deliveries, a new secret
  const test = await http(A.cookie, 'POST', `${base}/${hook.id}/test`)
  check('a test call says how it went', [200, true, 200], [test.status, test.json.ok, test.json.status])
  check('…and arrives as a ping', true, calls.some((c) => c.headers['x-slandr-event'] === 'ping'))
  const deliveries = (await http(A.cookie, 'GET', `${base}/${hook.id}/deliveries`)).json.deliveries
  check('deliveries are listed, newest first, without what was sent', ['ping', true, 1, false],
    [deliveries[0]?.event, deliveries[0]?.ok, deliveries[0]?.tries, JSON.stringify(deliveries).includes('Glue-up')])
  const reset = await http(A.cookie, 'POST', `${base}/${hook.id}/secret`)
  check('a new secret', [200, true], [reset.status, reset.json.secret !== secret])
  secret = reset.json.secret
  calls.length = 0
  await http(A.cookie, 'POST', `${base}/${hook.id}/test`)
  check('…signs the next call', true, signed(secret, calls[0]))

  // ------------------------------------------------------------ failing
  answer = 302
  const moved = await http(A.cookie, 'POST', `${base}/${hook.id}/test`)
  check('a redirect isn\'t followed', [false, 302], [moved.json.ok, moved.json.status])
  answer = 500
  calls.length = 0
  await say(pub, 'This one fails')
  await heard('message.posted')
  await sleep(400)
  const [row] = await query(`select failing_since, enabled from outgoing_webhooks where id = $1`, [hook.id])
  const [failed] = (await http(A.cookie, 'GET', `${base}/${hook.id}/deliveries`)).json.deliveries
  check('a failed call is noted, and waits to be tried again', [true, true, false, 500, 1, true],
    [!!row.failing_since, row.enabled, failed.ok, failed.status, failed.tries, (await query(`select 1 from webhook_deliveries where id = $1`, [failed.id])).length === 1])
  // A day of failing: the next failure turns it off and tells the owner.
  await query(`update outgoing_webhooks set failing_since = now() - interval '25 hours' where id = $1`, [hook.id])
  await say(pub, 'The last straw')
  await sleep(2500)
  const off = (await http(A.cookie, 'GET', base)).json.webhooks[0]
  check('after a day of failures it\'s turned off, with the reason', [false, true], [off.enabled, /24 hours/.test(off.disabledReason ?? '')])
  check('…and the owner is told', 1, (await query(`select count(*)::int as n from user_notices where user_id = $1 and kind = 'webhook-off'`, [A.id]))[0].n)
  answer = 200
  calls.length = 0
  await say(pub, 'While it is off')
  await sleep(1800)
  check('nothing is sent while it\'s off', 0, calls.length)
  const on = await http(A.cookie, 'PATCH', `${base}/${hook.id}`, { enabled: true })
  check('turned back on, clean', [true, null, null], [on.json.webhook.enabled, on.json.webhook.disabledReason, on.json.webhook.failingSince])
  await say(pub, 'Back on')
  check('…and it sends again', true, await arrives('Back on'))

  // ------------------------------------------------------------ a receiver that never answers (0.10.0, F7, S47)
  // At most 100 calls wait for one webhook (2,000 for the instance); past that an event isn't queued, and its delivery
  // says so. Such a webhook has 2 calls out at a time, so a working one beside it keeps getting its calls at once.
  {
    const held = new Set()
    let heldMost = 0, heldCalls = 0
    const tarpit = createServer((req) => {
      heldCalls++
      held.add(req.socket)
      heldMost = Math.max(heldMost, held.size)
      req.socket.once('close', () => held.delete(req.socket))
    })
    await new Promise((r) => tarpit.listen(0, '127.0.0.1', r))
    const redis = new Redis(envVar('REDIS_URL'))
    try {
      const stuck = (await make(`http://127.0.0.1:${tarpit.address().port}/never`, { name: 'Tarpit', events: ['message.posted'], channelIds: [pub] })).json.webhook
      calls.length = 0
      const FLOOD = 110
      const sentAt = new Map()
      for (let i = 0; i < FLOOD; i++) {
        sentAt.set(`Flood ${i}.`, Date.now())
        await say(pub, `Flood ${i}.`)
      }
      await arrives(`Flood ${FLOOD - 1}.`, 5000)
      await sleep(500)
      const flood = calls.filter((c) => c.headers['x-slandr-event'] === 'message.posted' && c.body.includes('Flood '))
      const late = flood.map((c) => c.at - sentAt.get(JSON.parse(c.body).data.message.content))
      console.log(`  (the working webhook: ${flood.length} calls, slowest ${Math.max(0, ...late)} ms after its message; the tarpit: ${heldCalls} calls, ${heldMost} at once at most)`)
      check('a working webhook beside it gets every call, each within 2 s', [FLOOD, true], [new Set(flood.map((c) => JSON.parse(c.body).id)).size, late.every((ms) => ms < 2000)])
      check('…while the one that never answers has at most 2 calls out at once', [true, true], [heldMost <= 2, heldCalls >= 1])
      check('100 calls wait for it, no more', 100, await redis.zcard(`owh:waiting:${stuck.id}`))
      const [newest] = (await http(A.cookie, 'GET', `${base}/${stuck.id}/deliveries`)).json.deliveries
      check('…and an event past them isn\'t sent, which its deliveries say', [false, 'Not sent: too many calls were waiting for this webhook', 0],
        [newest?.ok, newest?.error, newest?.tries])
      check('…nor counted as waiting', FLOOD - 100, (await query(`select count(*)::int as n from webhook_deliveries where webhook_id = $1 and error = 'Not sent: too many calls were waiting for this webhook'`, [stuck.id]))[0].n)
      check('deleted, its calls stop waiting', 204, (await http(A.cookie, 'DELETE', `${base}/${stuck.id}`)).status)
      const until = Date.now() + 90_000
      while (Date.now() < until && (await redis.zcard(`owh:waiting:${stuck.id}`)) > 0) await sleep(500)
      check('…and their places are given back', 0, await redis.zcard(`owh:waiting:${stuck.id}`))
      check('…and it\'s out of the failing webhooks (fix round 2)', 0, await redis.sismember('owh:failing', stuck.id))
      // A webhook that answers, its address changed: it starts over, as one that hasn't answered yet (fix round 2)
      const moved = (await make(HOOK_URL, { name: 'Moved', events: ['message.posted'], channelIds: [pub] })).json.webhook
      await say(pub, 'Moved webhook first call.')
      await arrives('Moved webhook first call.', 5000)
      let was = 0
      for (let i = 0; i < 20 && !(was = await redis.sismember('owh:answering', moved.id)); i++) await sleep(150)
      await http(A.cookie, 'PATCH', `${base}/${moved.id}`, { url: `${HOOK_URL}/moved` })
      check('…a webhook that answers, its address changed, starts over (fix round 2)', [1, 0], [was, await redis.sismember('owh:answering', moved.id)])
      await http(A.cookie, 'DELETE', `${base}/${moved.id}`)
      // A call out while its webhook is moved or deleted, answered after: it gives back no standing (fix round 3)
      const lateCalls = []
      const lateReceiver = createServer((req, res) => { lateCalls.push(Date.now()); req.resume(); setTimeout(() => res.writeHead(200).end('ok'), 1500) })
      await new Promise((r) => lateReceiver.listen(0, '127.0.0.1', r))
      try {
        const lateUrl = `http://127.0.0.1:${lateReceiver.address().port}/late`
        const raced = async (what) => {
          const hook = (await make(lateUrl, { name: `Late ${what}`, events: ['message.posted'], channelIds: [pub] })).json.webhook
          const before = lateCalls.length
          await say(pub, `A call out while it's ${what}.`)
          for (let i = 0; i < 40 && lateCalls.length === before; i++) await sleep(100)
          if (what === 'moved') await http(A.cookie, 'PATCH', `${base}/${hook.id}`, { url: `${lateUrl}/new` })
          else await http(A.cookie, 'DELETE', `${base}/${hook.id}`)
          await sleep(2500)
          const standing = [await redis.sismember('owh:answering', hook.id), await redis.sismember('owh:failing', hook.id)]
          if (what === 'moved') await http(A.cookie, 'DELETE', `${base}/${hook.id}`)
          return [lateCalls.length > before, ...standing]
        }
        check('…a call answered after its webhook moved marks it nothing (fix round 3)', [true, 0, 0], await raced('moved'))
        check('…nor one answered after its webhook was deleted', [true, 0, 0], await raced('deleted'))
      } finally {
        lateReceiver.close()
      }
    } finally {
      for (const sock of held) sock.destroy()
      tarpit.close()
      redis.disconnect()
    }
  }

  // ------------------------------------------------------------ the send itself decides (fix round 4, read 3)
  // A queued call goes out only to the address it was judged for, while the same person answers for the webhook, is
  // still in the server and can still see the channel. Retries are made due at once through Redis rather than waited
  // for (the first is 60 s after a failure).
  {
    const redis = new Redis(envVar('REDIS_URL'))
    const boxes = []
    const box = async (status = 200) => {
      const b = { got: [], status }
      const srv = createServer((req, res) => { let body = ''; req.on('data', (c) => { body += c }); req.on('end', () => { b.got.push({ body, status: b.status }); res.writeHead(b.status); res.end('x') }) })
      await new Promise((r) => srv.listen(0, '127.0.0.1', r))
      boxes.push(srv)
      b.url = `http://127.0.0.1:${srv.address().port}/box`
      b.texts = (okOnly = true) => b.got.filter((c) => !okOnly || c.status === 200).map((c) => JSON.parse(c.body).data?.message?.content).filter(Boolean)
      return b
    }
    const waitingDue = async (hookId, n) => {
      for (let i = 0; i < 50; i++) {
        const due = (await redis.zrange('owh:due', 0, -1)).filter((m) => m.startsWith(`${hookId}/`))
        if (due.length >= n) return due
        await sleep(100)
      }
      return []
    }
    const retryNow = async (members) => { for (const m of members) await redis.zadd('owh:due', Date.now(), m) }
    try {
      const M = await signUp(P, 'qm', 'Mo Manager', { host: false })
      const N = await signUp(P, 'qn', 'Nia Mod', { host: false })
      users.push(M, N)
      const qs = (await http(A.cookie, 'POST', '/api/servers', { name: 'Queue Land' })).json.server.id
      await joinByInvite(A, qs, M, N)
      const mgr = (await http(A.cookie, 'POST', `/api/servers/${qs}/roles`, { name: 'Managers', permissions: String((1n << 12n) | 1n) })).json.role
      for (const u of [M, N]) await http(A.cookie, 'PUT', `/api/servers/${qs}/roles/${mgr.id}/members/${u.id}`)
      const mods = (await http(A.cookie, 'POST', `/api/servers/${qs}/roles`, { name: 'Mods', permissions: '0' })).json.role
      const chan = (name, isPrivate = false) => http(A.cookie, 'POST', `/api/servers/${qs}/channels`, { name, type: 'text', isPrivate }).then((r) => r.json.channel.id)
      const qbase = `${'/api/servers/'}${qs}/outgoing-webhooks`
      // B1: O's webhook ticks #staff (M can't see it); its receiver fails, so two #staff calls wait. Then #staff leaves
      // the ticks (unticked, or deleted) and M gives it M's address. Before, the retries went to M.
      for (const how of ['unticked', 'deleted']) {
        const staff = await chan(`staff-${how}`, true), news = await chan(`news-${how}`)
        const failing = await box(500), mine = await box()
        const h = (await http(A.cookie, 'POST', qbase, { name: `Audit ${how}`, url: failing.url, events: ['message.posted'], channelIds: [staff, news] })).json.webhook
        await say(staff, `B1 ${how} staff secret 1`)
        await say(staff, `B1 ${how} staff secret 2`)
        const waiting = await waitingDue(h.id, 2)
        if (how === 'unticked') await http(A.cookie, 'PATCH', `${qbase}/${h.id}`, { channelIds: [news] })
        else await http(A.cookie, 'DELETE', `/api/servers/${qs}/channels/${staff}`)
        const took = await http(M.cookie, 'PATCH', `${qbase}/${h.id}`, { url: mine.url })
        await retryNow(waiting)
        await sleep(2500)
        check(`a call waiting for its retry, its webhook given another person's address once #staff was ${how}, isn't sent there (fix round 4, read 3 B1)`,
          [2, 200, []], [waiting.length, took.status, mine.texts(false)])
        const rows = (await http(A.cookie, 'GET', `${qbase}/${h.id}/deliveries`)).json.deliveries
        check(`…its deliveries say why (${how})`, 2, rows.filter((d) => d.error === 'Not sent: its address, or who answers for it, changed after this call was queued.').length)
        check(`…nor is it waiting any more (${how})`, 0, await redis.zcard(`owh:waiting:${h.id}`))
        await http(A.cookie, 'DELETE', `${qbase}/${h.id}`)
      }
      // S1: N answers for a webhook and sees #mods-room through Mods; N's receiver fails, two calls wait; then N loses
      // the channel (the role taken), or is banned (a webhook that didn't ask for member.left). Before, the retries
      // went on to N's address.
      for (const how of ['role taken', 'banned']) {
        const room = await chan(`mods-${how.replace(' ', '-')}`, true)
        await http(A.cookie, 'PUT', `/api/servers/${qs}/roles/${mods.id}/members/${N.id}`)
        await http(A.cookie, 'PUT', `/api/servers/${qs}/channels/${room}/permissions/role/${mods.id}`, { allow: '1', deny: '0' })
        const nBox = await box(500)
        const h = (await http(N.cookie, 'POST', qbase, { name: `Nia ${how}`, url: nBox.url, events: ['message.posted'], channelIds: [room] })).json.webhook
        await say(room, `S1 ${how} 1`)
        await say(room, `S1 ${how} 2`)
        const waiting = await waitingDue(h.id, 2)
        const cut = how === 'role taken'
          ? await http(A.cookie, 'DELETE', `/api/servers/${qs}/roles/${mods.id}/members/${N.id}`)
          : await http(A.cookie, 'PUT', `/api/servers/${qs}/bans/${N.id}`, {})
        await sleep(500)
        const [atOnce] = await query('select enabled from outgoing_webhooks where id = $1', [h.id])
        nBox.status = 200
        await retryNow(waiting)
        await sleep(2500)
        const [row] = await query('select enabled from outgoing_webhooks where id = $1', [h.id])
        check(`retries stop once the person answering for it ${how === 'banned' ? 'is banned' : 'loses the channel'} (fix round 4, read 3 S1)`,
          [2, 204, [], how !== 'banned'], [waiting.length, cut.status, nBox.texts(), row?.enabled])
        if (how === 'banned') check('…and the banned person\'s webhook is off at once, though it didn\'t ask for member.left', false, atOnce?.enabled)
        await http(A.cookie, 'DELETE', `${qbase}/${h.id}`)
      }
      // N3: one whose person is gone, given the same address again, answers to whoever gave it; then Turn back on works
      {
        const G = await signUp(P, 'qg', 'Gus Gone', { host: false })
        users.push(G)
        await joinByInvite(A, qs, G)
        await http(A.cookie, 'PUT', `/api/servers/${qs}/roles/${mgr.id}/members/${G.id}`)
        const pubQ = await chan('pub-n3')
        const gBox = await box()
        const h = (await http(G.cookie, 'POST', qbase, { name: 'Gus hook', url: gBox.url, events: ['message.posted'], channelIds: [pubQ] })).json.webhook
        await http(G.cookie, 'DELETE', `/api/servers/${qs}/leave`)
        await http(A.cookie, 'GET', qbase)
        const again = await http(M.cookie, 'PATCH', `${qbase}/${h.id}`, { url: gBox.url })
        const on = await http(M.cookie, 'PATCH', `${qbase}/${h.id}`, { enabled: true })
        check('one whose person is gone, given the same address again, answers to whoever gave it, and turns back on (fix round 4, read 3 N3)',
          [200, 200, true, M.id], [again.status, on.status, on.json?.webhook?.enabled, await query('select created_by from outgoing_webhooks where id = $1', [h.id]).then((r) => r[0]?.created_by)])
        await http(A.cookie, 'DELETE', `${qbase}/${h.id}`)
      }
      // Read 4 N3: two calls wait for their retry; the webhook is turned off. Before, they ended silently and their
      // rows kept the receiver's last failure; now they aren't sent and their rows say why
      {
        const pubOff = await chan('pub-off')
        const offBox = await box(500)
        const h = (await http(A.cookie, 'POST', qbase, { name: 'Turned off', url: offBox.url, events: ['message.posted'], channelIds: [pubOff] })).json.webhook
        await say(pubOff, 'off 1')
        await say(pubOff, 'off 2')
        const waiting = await waitingDue(h.id, 2)
        const off = await http(A.cookie, 'PATCH', `${qbase}/${h.id}`, { enabled: false })
        offBox.status = 200
        await retryNow(waiting)
        await sleep(2500)
        const rows = (await http(A.cookie, 'GET', `${qbase}/${h.id}/deliveries`)).json.deliveries
        check('calls waiting for their retry when their webhook is turned off aren\'t sent, and their deliveries say why (fix round 5, read 4 N3)',
          [2, 200, [], 2, 0], [waiting.length, off.status, offBox.texts(), rows.filter((d) => d.error === 'Not sent: the webhook was turned off before this call was sent.').length, await redis.zcard(`owh:waiting:${h.id}`)])
        await http(A.cookie, 'DELETE', `${qbase}/${h.id}`)
      }
      // B2: M's webhook (M's address XM) ticks #news. O, who sees #staff, gives it O's address and ticks #staff, while
      // M keeps saving the address it had. Before, the stale save could put XM back with O answering (4 of 8 trials).
      {
        const staff = await chan('staff-race', true), news = await chan('news-race')
        let wrong = 0, leaked = 0
        const statuses = {}
        for (let t = 0; t < 4; t++) {
          const xm = await box(), xo = await box()
          const h = (await http(M.cookie, 'POST', qbase, { name: `Race ${t}`, url: xm.url, events: ['message.posted'], channelIds: [news] })).json.webhook
          if (t === 0) {
            const same = await http(M.cookie, 'PATCH', `${qbase}/${h.id}`, { url: xm.url })
            check('saving a webhook\'s own address again, and nothing else, changes nothing (fix round 4)', [200, xm.url, M.id],
              [same.status, ...(await query('select url, created_by from outgoing_webhooks where id = $1', [h.id]).then(([r]) => [r.url, r.created_by]))])
          }
          let racing = true
          const loops = Array.from({ length: 6 }, async () => {
            while (racing) {
              const r = await http(M.cookie, 'PATCH', `${qbase}/${h.id}`, { url: xm.url })
              statuses[r.status] = (statuses[r.status] ?? 0) + 1
            }
          })
          await sleep(100)
          await http(A.cookie, 'PATCH', `${qbase}/${h.id}`, { url: xo.url, channelIds: [news, staff] })
          await sleep(250)
          racing = false
          await Promise.all(loops)
          const [row] = await query('select url, created_by from outgoing_webhooks where id = $1', [h.id])
          if (row.url === xm.url && row.created_by === A.id) wrong++
          await say(staff, `B2 race ${t} staff`)
          await sleep(1500)
          if (xm.texts().some((x) => x.includes('staff'))) leaked++
          await http(A.cookie, 'DELETE', `${qbase}/${h.id}`)
        }
        console.log(`  (the stale-save race, 4 trials: M's saves answered ${JSON.stringify(statuses)})`)
        check('a stale save never puts the old address back with the new person answering, and #staff never reaches it (fix round 4, read 3 B2)', [0, 0], [wrong, leaked])
        check('…and the racing saves were each answered 200, 403 or 409', [], Object.keys(statuses).filter((k) => !['200', '403', '409'].includes(k)))
      }
      await http(A.cookie, 'DELETE', `/api/servers/${qs}`)
    } finally {
      for (const s of boxes) s.close()
      redis.disconnect()
    }
  }

  // ------------------------------------------------------------ the limit, and gone
  for (let i = 0; i < 9; i++) await make(HOOK_URL, { name: `Hook ${i}`, events: ['member.left'], channelIds: [] })
  check('ten per server', 409, (await make(HOOK_URL)).status)
  check('someone else\'s server', 404, (await http(A.cookie, 'GET', `/api/servers/00000000-0000-4000-8000-000000000000/outgoing-webhooks`)).status)
  check('deleted', 204, (await http(A.cookie, 'DELETE', `${base}/${hook.id}`)).status)
  check('…with its deliveries', 0, (await query(`select count(*)::int as n from webhook_deliveries where webhook_id = $1`, [hook.id]))[0].n)
  check('the audit log has it', ['outgoing_webhook.create', 'outgoing_webhook.off', 'outgoing_webhook.delete'],
    await query(`select action from audit_log where server_id = $1 and action in ('outgoing_webhook.create', 'outgoing_webhook.off', 'outgoing_webhook.delete') and details->>'name' = 'Dash' order by created_at`, [serverId]).then((rows) => rows.map((r) => r.action)))
  await http(A.cookie, 'DELETE', `/api/servers/${serverId}`)
  check('deleting the server deletes its webhooks', 0, (await query(`select count(*)::int as n from outgoing_webhooks where server_id = $1`, [serverId]))[0].n)
} finally {
  for (const s of sockets) s.disconnect()
  receiver.close()
  for (const u of users) await deleteAccount(u)
  await finish()
}
