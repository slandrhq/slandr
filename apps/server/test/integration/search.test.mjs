// Search (3.4, 2.3): every word (or a longer word it starts), newest first,
// with filters as chips or typed (from:, in:, has:); only channels you can
// read (private ones you're let into); thread replies included, deleted
// messages never; a direct message searches just that conversation.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, connect, emit, sleep } from './helpers.mjs'

const P = 'it-search'
await cleanupLeftovers(P)

const O = await signUp(P, 'owner', 'Otto Owner'), U = await signUp(P, 'user', 'Una User'), X = await signUp(P, 'outsider', 'Xen Outsider')
const users = [O, U, X]
const sockets = []

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Search Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${serverId}/channels`
  await joinByInvite(O, serverId, U)
  const secret = (await http(O.cookie, 'POST', base, { name: 'secret' })).json.channel
  await http(O.cookie, 'PATCH', `${base}/${secret.id}`, { isPrivate: true })
  const builds = (await http(O.cookie, 'POST', base, { name: 'build-log' })).json.channel

  const [oS, uS] = [await connect(O), await connect(U)]
  sockets.push(oS, uS)
  const send = async (s, content, channelId = general, extra = {}) => {
    const r = await emit(s, 'message:send', { channelId, content, nonce: crypto.randomUUID(), ...extra })
    await sleep(15) // distinct times, so "newest first" is well defined
    return r.messageId
  }
  const synced = await send(uS, 'Morning all. The shared drive is synced again!')
  const stale = await send(oS, 'Ping me if the drive still looks stale: https://example.com/drive')
  const reply = await send(uS, 'Drive permissions look off to me', general, { parentId: synced })
  await send(oS, 'Secret drive plans', secret.id)
  const plans = await send(oS, 'Uploaded the new plans to the shared drive folder.', builds.id)
  await send(oS, 'Lunch at noon?')
  const gone = await send(uS, 'This drive note gets deleted')
  await http(U.cookie, 'DELETE', `${base}/${general}/messages/${gone}`)

  const search = async (who, params) => {
    const r = await http(who.cookie, 'GET', `/api/servers/${serverId}/search?${new URLSearchParams(params)}`)
    return r.status === 200 ? r.json : { status: r.status }
  }
  const ids = (r) => r.results?.map((m) => m.id)

  // ------------------------------------------------------------ words
  const drive = await search(U, { q: 'drive' })
  check('every match you can read, newest first (not private, not deleted)', [[plans, reply, stale, synced], 4, ['drive']], [ids(drive), drive.total, drive.terms])
  check('with where and who', ['build-log', 'Otto Owner'], [drive.results[0].channelName, drive.results[0].author.name])
  check('a thread reply says so', synced, drive.results[1].parentId)
  check('the start of a word matches', 4, (await search(U, { q: 'dri' })).total)
  check('every word must match', [plans, synced], ids(await search(U, { q: 'shared DRIVE' })))
  check('punctuation is ignored', 4, (await search(U, { q: "drive & | ! :* ' (" })).total)
  check('the owner also finds the private channel', 5, (await search(O, { q: 'drive' })).total)

  // ------------------------------------------------------------ filters
  check('from: someone', [plans, stale], ids(await search(U, { q: 'from:otto drive' })))
  check('in: a channel', [plans], ids(await search(U, { q: 'drive in:build-log' })))
  check("in: a channel you can't see", 0, (await search(U, { q: 'drive in:secret' })).total)
  check('has:link', [stale], ids(await search(U, { q: 'has:link' })))
  check('chips: channel, author, link', [[plans], [reply, synced], [stale]], [
    ids(await search(U, { q: 'drive', channelId: builds.id })),
    ids(await search(U, { q: 'drive', authorId: U.id })),
    ids(await search(U, { q: 'drive', has: 'link' })),
  ])
  check('a date', [0, 4], [(await search(U, { q: 'drive', after: new Date(Date.now() + 60_000).toISOString() })).total, (await search(U, { q: 'drive', after: new Date(Date.now() - 3_600_000).toISOString() })).total])
  check('nothing to search for', [0, []], [(await search(U, { q: '   ' })).total, ids(await search(U, { q: '' }))])

  // ------------------------------------------------------------ pages
  const first = await search(U, { q: 'drive', limit: 3 })
  const next = await search(U, { q: 'drive', limit: 3, before: first.results.at(-1).id })
  check('pages', [3, true, [synced], false, 4], [first.results.length, first.hasMore, ids(next), next.hasMore, next.total])

  // ------------------------------------------------------------ each channel's own Read history (0.10.0 F9a, S107, S110)
  // Search asks View channel and Read history after each channel's permissions, as opening it does; before, Read
  // history was asked server-wide alone, so a channel's deny didn't count, nor a channel's allow without it server-wide
  const READ = 1n << 2n, VIEW = 1n
  const everyone = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles.find((r) => r.position === 0)
  const ledger = (await http(O.cookie, 'POST', base, { name: 'ledger' })).json.channel
  await send(oS, 'The drive ledger, for staff', ledger.id)
  check('(Read history denied to @everyone in #ledger, View kept)', 200, (await http(O.cookie, 'PUT', `${base}/${ledger.id}/permissions/role/${everyone.id}`, { allow: String(VIEW), deny: String(READ) })).status)
  check('a channel whose Read history is denied to you: listed, not readable, and nothing of it found', [true, 403, false, 4],
    [(await http(U.cookie, 'GET', base)).json.channels.some((c) => c.id === ledger.id), (await http(U.cookie, 'GET', `${base}/${ledger.id}/messages`)).status,
      (await search(U, { q: 'drive' })).results.some((m) => m.channelId === ledger.id), (await search(U, { q: 'drive' })).total])
  check('…the owner still finds it', 6, (await search(O, { q: 'drive' })).total)
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/roles/${everyone.id}`, { permissions: String(BigInt(everyone.permissions) & ~(VIEW | READ)) })
  await http(O.cookie, 'PUT', `${base}/${ledger.id}/permissions/role/${everyone.id}`, { allow: String(VIEW | READ), deny: '0' })
  check('with neither View nor Read history server-wide, a channel that allows both is listed and found, and nothing else', [['ledger'], [ledger.id]],
    [(await http(U.cookie, 'GET', base)).json.channels.map((c) => c.name), (await search(U, { q: 'drive' })).results.map((m) => m.channelId)])
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/roles/${everyone.id}`, { permissions: everyone.permissions })
  await http(O.cookie, 'DELETE', `${base}/${ledger.id}`)

  // ------------------------------------------------------------ who
  check('outsiders get nothing', 404, (await search(X, { q: 'drive' })).status)

  // ------------------------------------------------------------ a DM
  const dm = (await http(U.cookie, 'POST', '/api/dms', { userId: O.id })).json.channelId
  const dmMessage = await send(uS, 'Did the drive sync for you?', dm)
  const inDm = await http(O.cookie, 'GET', `/api/dms/${dm}/search?q=drive`)
  check('search one conversation', [200, [dmMessage]], [inDm.status, inDm.json?.results?.map((m) => m.id)])
  check('the server search leaves DMs out', false, ids(await search(U, { q: 'drive' })).includes(dmMessage))
  check('only its two people', 404, (await http(X.cookie, 'GET', `/api/dms/${dm}/search?q=drive`)).status)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) {
    for (const s of await query(`select id from servers where owner_id = $1`, [u.id])) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
}
await finish()
