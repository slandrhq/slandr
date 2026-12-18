// What a live connection hears that it shouldn't (0.10.0, K3 A6). The cast's server (cast.mjs) gets a role R and four
// private channels only R opens (#p, a voice channel, a forum, a pages channel); one more server T. Sockets: `allowed`
// (holds R), `denied` (held R, joined every private room and followed a thread, then lost R: S27's case), `outsider`
// (in T only), `minor` (hasn't said they're 18), an Admin looking in (view mode) and the cast's bot (holds R). Then, in
// #p and its siblings, every kind of thing that tells a socket something: a message by socket and by a webhook (HTTP),
// an edit, a delete, a reaction, a pin, a thread and its reply, a thread lock, typing, a poll and a vote, a forum post, a
// page saved and edited, a mention of `denied`, a reply to `denied`'s message from before, a forward out into #general,
// a voice join, an event placed in the voice channel and someone's Interested, a held message and its posting, read
// marks; the 18+ channel's message for `minor`. Asserted: every event `denied`, `outsider` and `minor` heard is listed
// and none carries a canary word, a private channel's id or an id of what's in them, but by design (each named below,
// with why); `allowed` and the bot heard each (so a silent server can't pass); `channel:join` refused the same, byte
// for byte, as a random id; nothing sent into #p by `denied` is stored or relayed. Then forty sockets of `denied` and
// `outsider` while #p is busy; then sessions ending (signing out, running out, a bot's token revoked, signing out
// everywhere else). Who hears what by reading the code: test/unit/socket-audiences.test.mjs.
// A leak found here and not yet fixed (KNOWN) is told apart and printed as TODO with its lead, not failed (as in
// access-agree); any other fails, naming the event.
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { BASE, ORIGIN, REPO, T, check, confirm, connect, emit, finish, http, joinByInvite, listenAll, lkJoined, lkLeft, query, signIn, signUp, deleteAccount, sleep } from './helpers.mjs'
import { BIT, buildCast } from './cast.mjs'

const { io } = createRequire(`${REPO}/apps/client/package.json`)('socket.io-client')
const P = 'it-leak'
const started = Date.now()
const V = BIT.VIEW_CHANNEL
// The leads found here, kept as TODO until their fix (none left: K3-1, a session signed out or run out keeping its
// sockets, and K3-2, server:updated carrying the whole servers row, were fixed in 0.10.0 F9a and are checks below)
const KNOWN = {}
const todo = Object.fromEntries(Object.keys(KNOWN).map((k) => [k, []]))

const sockets = []
const connectBot = (token) => new Promise((resolve, reject) => {
  const s = io(BASE, { auth: { token }, extraHeaders: { Origin: ORIGIN }, transports: ['websocket'], reconnection: false, forceNew: true })
  s.on('connect', () => resolve(s))
  s.on('connect_error', reject)
})
const open = async (user) => { const s = listenAll(await connect(user)); sockets.push(s); return s }
const openBot = async (token) => { const s = listenAll(await connectBot(token)); sockets.push(s); return s }
/** Whether a connection with this cookie (or token) is let in at all. */
const letIn = (auth) => new Promise((resolve) => {
  const s = io(BASE, { ...(auth.token ? { auth: { token: auth.token } } : { extraHeaders: { Cookie: auth.cookie, Origin: ORIGIN } }), ...(auth.token && { extraHeaders: { Origin: ORIGIN } }),
    transports: ['websocket'], reconnection: false, forceNew: true })
  s.on('connect', () => { s.disconnect(); resolve('connected') })
  s.on('connect_error', (e) => resolve(`refused: ${e.message}`))
  setTimeout(() => { s.disconnect(); resolve('no answer') }, 3000)
})
const dropped = (s, ms) => new Promise((resolve) => {
  if (!s.connected) return resolve(0)
  const at = Date.now()
  s.once('disconnect', () => resolve(Date.now() - at))
  setTimeout(() => resolve(null), ms)
})
// (what should arrive is waited for, up to a bound, then checked: 0.10.0 F9a, where the 18+ check's fixed 300 ms missed
// about one run in 30; what shouldn't arrive is given settle()'s 300 ms after the step that would send it)
const settle = () => sleep(300)
const until = async (ready, ms = 5000) => { const end = Date.now() + ms; while (!ready() && Date.now() < end) await sleep(25); return ready() }

let cast, T2, completed = false
try {
  // (a small population: the seeded overrides need someone to land on)
  cast = await buildCast(P, { population: 2 })
  const { people } = cast
  const O = people.principal, S = cast.serverId, base = `/api/servers/${S}`
  const allowed = people.listed, denied = people.member, outsider = people.outsider, minor = people.minor, look = people.admViewer
  const general = cast.channels.general.id, age = cast.channels.age.id
  const voiceOn = !!(await http(null, 'GET', '/api/instance')).json.instance?.voiceEnabled

  // ------------------------------------------------------------ the fixture: R, four private channels, server T
  const R = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Keepers', permissions: '0' })).json.role
  const give = (u, id = R.id) => http(O.cookie, 'PUT', `${base}/roles/${id}/members/${u.id}`)
  for (const u of [allowed, denied]) await give(u)
  await http(O.cookie, 'PUT', `${base}/roles/${R.id}/members/${people.bot.id}`)
  const privateChannel = async (name, type) => {
    const c = (await http(O.cookie, 'POST', `${base}/channels`, { name, type })).json.channel
    await http(O.cookie, 'PUT', `${base}/channels/${c.id}/permissions/role/${cast.everyoneId}`, { allow: '0', deny: String(V) })
    await http(O.cookie, 'PUT', `${base}/channels/${c.id}/permissions/role/${R.id}`, { allow: String(V), deny: '0' })
    return c.id
  }
  const p = await privateChannel('p', 'text'), pVoice = await privateChannel('p-voice', 'voice'), pForum = await privateChannel('p-forum', 'forum'), pPages = await privateChannel('p-pages', 'pages')
  const siblings = { p, pVoice, pForum, pPages }
  const created = (await http(outsider.cookie, 'POST', '/api/servers', { name: `Leak T ${T}` })).json
  T2 = { id: created.server.id, owner: outsider }
  const tChannel = created.defaultChannelId
  // Another pair's conversation: the Principal's with the Provost
  const otherDm = (await http(O.cookie, 'POST', '/api/dms', { userId: people.provost.id })).json
  const otherDmId = otherDm.channel?.id ?? otherDm.channelId ?? otherDm.id

  // Everything that must not reach the denied side: the canary words, the private channels' ids, and the ids of what's in
  // them (messages, a page, a poll, an event), added as they're made
  const CANARY = `k3canary${T}`
  const secret = new Set([CANARY, ...Object.values(siblings)])
  const ageSecret = new Set([`${CANARY}age`])
  const say = async (s, channelId, content, more = {}) => {
    const r = await emit(s, 'message:send', { nonce: randomUUID(), channelId, content, ...more })
    if (r.messageId) secret.add(r.messageId)
    return r
  }

  // ------------------------------------------------------------ sockets, and S27's case: denied is in before R goes
  const sO = await open(O), sAllowed = await open(allowed), sDenied = await open(denied), sOutsider = await open(outsider), sMinor = await open(minor), sLook = await open(look)
  const sBot = cast.botToken ? await openBot(cast.botToken) : null
  const joins = async (s, ids) => { const out = []; for (const id of ids) out.push((await emit(s, 'channel:join', { channelId: id })).success); return out }
  const inAll = [p, pForum, pPages, pVoice]
  check('the Principal, the one let in, the one about to lose it and the bot follow #p and its siblings', [true, true, true, true],
    [(await joins(sO, [...inAll, general, age])).every(Boolean), (await joins(sAllowed, [...inAll, general])).every(Boolean), (await joins(sDenied, [...inAll, general])).every(Boolean),
      sBot ? (await joins(sBot, [...inAll, general])).every(Boolean) : true])
  await joins(sMinor, [general]); await joins(sOutsider, [tChannel])
  check('an Admin looking in (view) opens #p', true, (await emit(sLook, 'channel:join', { channelId: p })).success)
  // denied writes in #p and follows a thread while let in
  const old = await say(sDenied, p, `${CANARY} denied's own, from before`)
  const starter = await say(sO, p, `${CANARY} a thread starts`)
  check('denied replies in a thread of #p while let in, and so follows it', true, (await say(sDenied, p, `${CANARY} denied's reply`, { parentId: starter.messageId })).success)
  check('…then loses R', 204, (await http(O.cookie, 'DELETE', `${base}/roles/${R.id}/members/${denied.id}`)).status)
  await settle()
  const mark = new Map(sockets.map((s) => [s, s.heard.length]))
  const since = (s) => s.heard.slice(mark.get(s) ?? 0)

  // ------------------------------------------------------------ what happens in #p and its siblings
  const done = {}
  const drive = async (what, fn) => { try { done[what] = await fn() } catch (err) { done[what] = `failed: ${err.message}` } await settle() }
  await drive('message by socket', async () => (await say(sO, p, `${CANARY} by socket`)).success)
  const hook = (await http(O.cookie, 'POST', `${base}/channels/${p}/webhooks`, { name: 'Leak hook' })).json?.webhook
  await drive('message by a webhook (HTTP)', async () => (await fetch(hook.url.replace(ORIGIN, BASE), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: `${CANARY} by webhook` }) })).status)
  const target = await say(sO, p, `${CANARY} to be edited`)
  await drive('edit', async () => (await http(O.cookie, 'PATCH', `${base}/channels/${p}/messages/${target.messageId}`, { content: `${CANARY} edited` })).status)
  await drive('reaction', async () => (await http(allowed.cookie, 'PUT', `/api/messages/${target.messageId}/reactions/${encodeURIComponent('👍')}`)).status)
  await drive('pin', async () => (await http(O.cookie, 'PUT', `${base}/channels/${p}/messages/${target.messageId}/pin`, {})).status)
  await drive('thread reply', async () => (await say(sO, p, `${CANARY} a reply`, { parentId: starter.messageId })).success)
  await drive('thread lock', async () => (await http(O.cookie, 'PUT', `${base}/channels/${p}/messages/${starter.messageId}/thread-lock`, { locked: true })).status)
  await drive('typing', async () => { sO.emit('typing:start', { channelId: p }); return true })
  const poll = await say(sO, p, '', { poll: { question: `${CANARY} a poll`, answers: [{ text: `${CANARY} yes` }, { text: `${CANARY} no` }], hours: 24 } })
  await settle()
  const pollView = sAllowed.heard.find(([e, m]) => e === 'message:new' && m?.id === poll.messageId)?.[1]?.poll
  if (pollView?.id) secret.add(pollView.id)
  await drive('a vote', async () => (await http(allowed.cookie, 'PUT', `/api/polls/${pollView?.id}/votes`, { answerIds: [pollView?.answers?.[0]?.id] })).status)
  await drive('forum post', async () => (await say(sO, pForum, `${CANARY} a post's words`, { title: `${CANARY} a post` })).success)
  const page = (await http(O.cookie, 'POST', `/api/channels/${pPages}/pages`, { title: `${CANARY} a page`, content: `${CANARY} its words` })).json?.page
  if (page?.id) secret.add(page.id)
  await settle()
  await drive('page edit', async () => (await http(O.cookie, 'PUT', `/api/channels/${pPages}/pages/${page?.id}`, { title: `${CANARY} a page`, content: `${CANARY} its new words`, baseVersion: page?.version })).status)
  await drive('a mention of denied', async () => (await say(sO, p, `${CANARY} <@${denied.id}> look`)).success)
  await drive("a reply to denied's old message", async () => (await say(sO, p, `${CANARY} replying to you`, { parentId: old.messageId })).success)
  const forwardSource = await emit(sO, 'message:send', { nonce: randomUUID(), channelId: p, content: `forwarded words ${T}` })
  await settle()
  await drive('a forward out of #p into #general', async () => (await http(O.cookie, 'POST', `/api/messages/${forwardSource.messageId}/forward`, { to: [general] })).status)
  if (voiceOn) {
    await drive('a voice join', async () => { const j = await lkJoined(pVoice, allowed); done.voiceSid = j.sid; return j.status })
  }
  const inHours = (h) => new Date(Date.now() + h * 3600_000).toISOString()
  const event = (await http(O.cookie, 'POST', `${base}/events`, { name: `${CANARY} an event`, startsAt: inHours(3), kind: 'voice', channelId: pVoice })).json?.event
  if (event?.id) secret.add(event.id)
  await settle()
  await drive("someone's Interested in it", async () => (await http(allowed.cookie, 'PUT', `${base}/events/${event?.id}/interest`, { interested: true })).status)
  const filter = (await http(O.cookie, 'POST', `${base}/filters`, { name: 'Leak hold', words: [`hold${T}`], action: 'hold' })).json?.filter
  const held = await emit(sAllowed, 'message:send', { nonce: randomUUID(), channelId: p, content: `${CANARY} hold${T}` })
  if (held.held?.id) secret.add(held.held.id)
  await settle()
  await drive('a held message posted', async () => { const r = await http(O.cookie, 'POST', `${base}/held/${held.held?.id}/post`); if (r.json?.message?.id) secret.add(r.json.message.id); return r.status })
  if (filter?.id) await http(O.cookie, 'DELETE', `${base}/filters/${filter.id}`)
  await drive('read marks', async () => (await http(allowed.cookie, 'POST', `${base}/channels/${p}/read`)).status)
  const ageMessage = await emit(sO, 'message:send', { nonce: randomUUID(), channelId: age, content: `${CANARY}age for those 18 or older` })
  await drive('the start channels name #p, then the server is renamed', async () => {
    await http(O.cookie, 'PUT', `${base}/onboarding`, { startChannelIds: [general, p] })
    return (await http(O.cookie, 'PATCH', base, { name: `Cast ${P} renamed` })).status
  })
  await drive('delete', async () => (await http(O.cookie, 'DELETE', `${base}/channels/${p}/messages/${target.messageId}`)).status)
  if (voiceOn) await lkLeft(pVoice, allowed, done.voiceSid)
  await settle()
  console.log(`  driven: ${JSON.stringify(done)}`)
  check('each thing was done (2xx, or a socket\'s yes)', [], Object.entries(done).filter(([k, v]) => k !== 'voiceSid' && v !== true && !(typeof v === 'number' && v >= 200 && v < 300)).map(([k, v]) => `${k}: ${v}`))

  // ------------------------------------------------------------ what each side heard
  const names = (list) => { const n = {}; for (const [e] of list) n[e] = (n[e] ?? 0) + 1; return n }
  const carries = (payload, words) => { const s = JSON.stringify(payload ?? null); return [...words].filter((w) => s.includes(w)) }
  // By design: the forward into #general is meant to be heard, and its jump link names where it came from (a channel the
  // reader can't open, and its message); minor sees the 18+ channel listed, so its activity's ids (never its words) reach them
  const BY_DESIGN = [
    { why: "a forward out of #p into #general: heard in #general, and its `forward.source` names #p and the message, a link the reader can't open: by design (decided 2026-11-03, as Discord does)",
      match: ([e, m]) => e === 'message:new' && m?.channelId === general && m?.forward?.source?.channelId === p },
  ]
  const KNOWN_SHAPES = []
  for (const [who, s, words] of [['denied', sDenied, secret], ['outsider', sOutsider, secret], ['minor', sMinor, new Set([...secret, ...ageSecret])]]) {
    const heard = since(s)
    console.log(`  ${who} heard ${heard.length} event(s): ${JSON.stringify(names(heard))}`)
    const leaks = [], byDesign = []
    for (const h of heard) {
      const hits = carries(h[1], words)
      if (!hits.length) continue
      const d = BY_DESIGN.find((b) => b.match(h))
      if (d) { byDesign.push(d.why); continue }
      const k = KNOWN_SHAPES.find((x) => x.match(h))
      if (k) { todo[k.lead].push(`${who} heard ${h[0]} carrying ${hits.map((x) => (x === CANARY ? 'the canary' : Object.entries(siblings).find(([, id]) => id === x)?.[0] ?? 'an id of #p\'s')).join(', ')}`); continue }
      leaks.push(`${h[0]} ${JSON.stringify(h[1]).slice(0, 160)}`)
    }
    check(`${who} heard nothing carrying the canary, a private channel's id or an id of what's in them (but by design)`, [], leaks)
    if (byDesign.length) console.log(`  (${who}, by design: ${[...new Set(byDesign)].join('; ')})`)
  }
  check('denied heard the forward into #general (meant to be heard)', true, since(sDenied).some(([e, m]) => e === 'message:new' && m?.channelId === general && m?.forward))
  // The SERVER_UPDATED a member hears, beside what GET /api/servers/:serverId answers them (0.10.0 F9a, S113; K3-2 until
  // then: the whole servers row, the channels to start in among it)
  const told = since(sDenied).find(([e]) => e === 'server:updated')?.[1]?.server
  const asked = (await http(denied.cookie, 'GET', base)).json?.server
  const extra = told && asked ? Object.keys(told).filter((k) => !(k in asked)) : ['(no server:updated heard)']
  check('server:updated tells a member nothing GET /api/servers/:serverId doesn\'t', [], extra)

  // The allowed side heard each of them (so hearing nothing above isn't a silent server)
  const has = (s, e, pred = () => true) => since(s).some(([x, m]) => x === e && pred(m))
  const inP = (m) => m?.channelId === p
  const want = {
    'message:new in #p': (s) => has(s, 'message:new', inP), 'message:edited': (s) => has(s, 'message:edited', inP), 'message:deleted': (s) => has(s, 'message:deleted', inP),
    'message:reaction': (s) => has(s, 'message:reaction', inP), 'message:pinned': (s) => has(s, 'message:pinned', inP), 'thread:updated': (s) => has(s, 'thread:updated', inP),
    'thread:locked': (s) => has(s, 'thread:locked', inP), 'typing:update': (s) => has(s, 'typing:update', inP), 'poll:updated': (s) => has(s, 'poll:updated', inP),
    'forum:post': (s) => has(s, 'forum:post', (m) => m?.channelId === pForum), 'page:updated': (s) => has(s, 'page:updated', (m) => m?.channelId === pPages),
    'channel:activity in #p': (s) => has(s, 'channel:activity', inP),
    ...(voiceOn && { 'a voice participant': (s) => since(s).some(([e, m]) => e.startsWith('voice:') && m?.channelId === pVoice) }),
  }
  await until(() => Object.values(want).every((f) => f(sAllowed)) && has(sO, 'message:new', (m) => m?.id === ageMessage.messageId) && has(sLook, 'message:new', inP)
    && (!sBot || Object.entries(want).every(([k, f]) => ['typing:update', 'page:updated', 'channel:activity in #p'].includes(k) || f(sBot))))
  check('the one let in heard every one of them', [], Object.entries(want).filter(([, f]) => !f(sAllowed)).map(([k]) => k))
  if (sBot) check('…and so did the bot holding R', [], Object.entries(want).filter(([k, f]) => !['typing:update', 'page:updated', 'channel:activity in #p'].includes(k) && !f(sBot)).map(([k]) => k))
  check('the Admin looking in heard #p\'s messages after opening it', true, has(sLook, 'message:new', inP))
  check('minor heard nothing of the 18+ channel\'s words', [], since(sMinor).filter(([, m]) => JSON.stringify(m ?? null).includes(`${CANARY}age`)).map(([e]) => e))
  check('…while someone 18 or older heard it', true, has(sO, 'message:new', (m) => m?.id === ageMessage.messageId))

  // ------------------------------------------------------------ channel:join refused as for a random id, byte for byte
  const nothing = JSON.stringify(await emit(sDenied, 'channel:join', { channelId: randomUUID() }))
  const refusals = {
    'denied, #p': await emit(sDenied, 'channel:join', { channelId: p }),
    'denied, the private forum': await emit(sDenied, 'channel:join', { channelId: pForum }),
    'minor, the 18+ channel': await emit(sMinor, 'channel:join', { channelId: age }),
    "a member of S, T's channel": await emit(sDenied, 'channel:join', { channelId: tChannel }),
    "denied, another pair's conversation": await emit(sDenied, 'channel:join', { channelId: otherDmId }),
    "the outsider, S's #general": await emit(sOutsider, 'channel:join', { channelId: general }),
  }
  check(`channel:join refuses each the same as a random id (${nothing})`, [], Object.entries(refusals).filter(([, a]) => JSON.stringify(a) !== nothing).map(([k, a]) => `${k}: ${JSON.stringify(a)}`))

  // ------------------------------------------------------------ sending into #p from outside: nothing stored, nothing relayed
  mark.set(sAllowed, sAllowed.heard.length)
  const intruding = await emit(sDenied, 'message:send', { nonce: randomUUID(), channelId: p, content: `${CANARY} intruder` })
  sDenied.emit('typing:start', { channelId: p })
  await settle()
  check('denied\'s message:send into #p is refused as for a random id, and nothing is stored', [{ success: false, error: 'Not found' }, 0],
    [intruding, (await query(`select count(*)::int n from messages where content = $1`, [`${CANARY} intruder`]))[0].n])
  check('…nor any typing relayed', [], since(sAllowed).filter(([e, m]) => e === 'typing:update' && m?.userId === denied.id).map(([e]) => e))

  // ------------------------------------------------------------ forty sockets on the denied side while #p is busy
  const crowd = []
  for (let i = 0; i < 20; i++) crowd.push(await open(denied), await open(outsider))
  for (const s of crowd) await emit(s, 'channel:join', { channelId: p })
  for (const s of crowd) mark.set(s, s.heard.length)
  mark.set(sAllowed, sAllowed.heard.length)
  const busyStart = Date.now()
  const busy = []
  for (let i = 0; i < 50; i++) {
    busy.push(say(sO, p, `${CANARY} busy ${i}`))
    if (i % 5 === 0) for (let k = 0; k < 2; k++) sO.emit(k ? 'typing:stop' : 'typing:start', { channelId: p })
  }
  await Promise.all(busy)
  await sleep(800)
  const heardAbout = crowd.map((s) => since(s).filter(([, m]) => carries(m, secret).length).length)
  console.log(`  50 messages and 20 typing updates in #p in ${Date.now() - busyStart} ms; the 40 sockets on the denied side heard ${crowd.reduce((n, s) => n + since(s).length, 0)} event(s) in all`)
  check('each of 20 sockets of denied and 20 of the outsider heard 0 events about #p', Array(40).fill(0), heardAbout)
  const order = since(sAllowed).filter(([e, m]) => e === 'message:new' && m?.channelId === p && m?.content?.startsWith(`${CANARY} busy `)).map(([, m]) => Number(m.content.split(' ').pop()))
  check('…while the one let in heard all 50 messages', 50, order.length)
  for (const s of crowd) s.disconnect()

  // ------------------------------------------------------------ sessions ending
  // (1) Two tabs on one session, signed out over HTTP: both should drop at once, hearing nothing after (K3-1)
  const tabs = await signUp(P, 'tabs', 'Tab Two')
  await joinByInvite(O, S, tabs)
  const tries = Number(process.env.LEAK_SIGNOUT_TRIES ?? 20)
  const times = [], heardAfter = [], refused = []
  for (let i = 0; i < tries; i++) {
    const me = i === 0 ? tabs : await signIn(tabs.email)
    const a = await open(me), b = await open(me)
    for (const s of [a, b]) await emit(s, 'channel:join', { channelId: general })
    const out = await http(me.cookie, 'POST', '/api/auth/sign-out', {})
    if (out.status !== 200) throw new Error(`sign-out ${out.status}`)
    const [ta, tb] = await Promise.all([dropped(a, 1000), dropped(b, 1000)])
    times.push(ta, tb)
    const before = [a.heard.length, b.heard.length]
    await emit(sO, 'message:send', { nonce: randomUUID(), channelId: general, content: `after sign-out ${i}` })
    await settle()
    heardAfter.push([a, b].filter((s, j) => s.heard.slice(before[j]).some(([e, m]) => e === 'message:new' && m?.content === `after sign-out ${i}`)).length)
    if (i === 0) refused.push(await letIn(me))
    a.disconnect(); b.disconnect()
  }
  const droppedIn1s = times.filter((t) => t !== null)
  console.log(`  signing out with two tabs open, ${tries} times: ${droppedIn1s.length} of ${times.length} sockets dropped within 1 s${droppedIn1s.length ? ` (slowest ${Math.max(...droppedIn1s)} ms)` : ''}; ${heardAfter.reduce((a, b) => a + b, 0)} of ${times.length} heard a message posted after`)
  // (0.10.0 F9a, S112; K3-1 until then: the sign-out closed no socket)
  check('signing out drops both tabs within 1 s, and neither hears what comes after', [times.length, 0], [droppedIn1s.length, heardAfter.reduce((a, b) => a + b, 0)])
  check('…and the signed-out cookie connects no more', ['refused: Unauthorized'], refused)

  // (2) A session that runs out with its socket open: the socket closes within a second of the session's time, by
  // itself (0.10.0 F9a, S112; K3-1 until then: it stayed until it next sent or joined); one renewed meanwhile stays
  const latest = async () => (await query(`select id from session where user_id = $1 order by created_at desc limit 1`, [tabs.id]))[0].id
  const soon = await signIn(tabs.email)
  const soonId = await latest()
  await query(`update session set expires_at = now() + interval '2 seconds' where id = $1`, [soonId])
  const runsOutAt = Date.now() + 2000
  const sSoon = await open(soon)
  await emit(sSoon, 'channel:join', { channelId: general })
  const soonGone = await dropped(sSoon, 4000)
  const late = soonGone === null ? null : Date.now() - runsOutAt
  console.log(`  a session run out with its socket open: closed ${late === null ? 'not within 4 s' : `${late} ms after its time`}`)
  check('a session that runs out drops its socket within 1 s of its time, by itself', true, late !== null && late < 1000)
  const kept = await signIn(tabs.email)
  const keptId = await latest()
  await query(`update session set expires_at = now() + interval '2 seconds' where id = $1`, [keptId])
  const sKept = await open(kept)
  // (renewed before its time, as the app's get-session does on a session older than a day)
  await query(`update session set expires_at = now() + interval '1 hour' where id = $1`, [keptId])
  const keptGone = await dropped(sKept, 3500)
  check('…a session renewed before its time keeps its socket past the old time', [null, true], [keptGone, sKept.connected])
  // (3) A session whose row runs out under an open socket (no timer for that time): its next join and send are refused,
  // and the socket closes
  const ran = await signIn(tabs.email)
  const sRan = await open(ran)
  await emit(sRan, 'channel:join', { channelId: general })
  const sessionId = await latest()
  await query(`update session set expires_at = now() - interval '1 minute' where id = $1`, [sessionId])
  const ranGone = dropped(sRan, 3000)
  const ranSend = await emit(sRan, 'message:send', { nonce: randomUUID(), channelId: general, content: `ran out ${T}` })
  check('…its next message:send isn\'t taken and the socket closes', [true, 0, true],
    [ranSend.success !== true, (await query(`select count(*)::int n from messages where content = $1`, [`ran out ${T}`]))[0].n, (await ranGone) !== null])

  // (3) A bot's token revoked: its socket goes, hears nothing more, can't come back; the bot's other token's socket stays
  if (cast.botToken) {
    // (Confirm it's you again first: the run beside it may be long, 0.10.0 K3 fix 1)
    await confirm(O)
    const minted = await http(O.cookie, 'POST', `/api/bots/${people.bot.id}/tokens`)
    if (minted.status !== 201) throw new Error(`the bot's second token: ${minted.status} ${JSON.stringify(minted.json)}`)
    const second = minted.json
    const sSecond = await openBot(second.token)
    await emit(sSecond, 'channel:join', { channelId: p })
    const tokenId = (await query(`select id from bot_tokens where bot_id = $1 order by created_at asc limit 1`, [people.bot.id]))[0].id
    const goes = dropped(sBot, 3000)
    check('revoking the bot\'s first token', 204, (await http(O.cookie, 'DELETE', `/api/bots/${people.bot.id}/tokens/${tokenId}`)).status)
    const went = await goes
    const heardBefore = sBot.heard.length
    mark.set(sSecond, sSecond.heard.length)
    await say(sO, p, `${CANARY} after the token went`)
    await settle()
    check('…its socket drops, hears nothing after, and the token connects no more', [true, 0, 'refused: Unauthorized'], [went !== null, sBot.heard.length - heardBefore, await letIn({ token: cast.botToken })])
    check('…while the other token\'s socket stays and keeps hearing #p', [true, true], [sSecond.connected, has(sSecond, 'message:new', (m) => m?.content === `${CANARY} after the token went`)])
  }

  // (4) Signing out everywhere else: every other session's socket drops, this one stays and hears
  const devices = [await signIn(tabs.email), await signIn(tabs.email), await signIn(tabs.email)]
  const [sHere, sThere1, sThere2] = [await open(devices[0]), await open(devices[1]), await open(devices[2])]
  for (const s of [sHere, sThere1, sThere2]) await emit(s, 'channel:join', { channelId: general })
  const goneThere = [dropped(sThere1, 2000), dropped(sThere2, 2000)]
  check('signing out everywhere else', 200, (await http(devices[0].cookie, 'DELETE', '/api/users/me/sessions')).status)
  const thereTimes = await Promise.all(goneThere)
  mark.set(sHere, sHere.heard.length)
  await emit(sO, 'message:send', { nonce: randomUUID(), channelId: general, content: `still here ${T}` })
  await settle()
  check('…drops the other two within 2 s, and this one stays and hears', [true, true, true], [thereTimes.every((t) => t !== null), sHere.connected, has(sHere, 'message:new', (m) => m?.content === `still here ${T}`)])
  await deleteAccount(devices[0])
  completed = true
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const [lead, list] of Object.entries(todo)) if (list.length) console.log(`TODO  ${lead}: ${KNOWN[lead]}: ${list.join('; ')}`)
  if (completed) for (const lead of Object.keys(todo)) if (!todo[lead].length) console.log(`NOTE  ${lead} no longer shows: make its TODO a check`)
  if (T2) await http(T2.owner.cookie, 'DELETE', `/api/servers/${T2.id}`)
  if (cast) await cast.cleanup()
  console.log(`(socket-leakage in ${((Date.now() - started) / 1000).toFixed(1)} s)`)
}
await finish()
