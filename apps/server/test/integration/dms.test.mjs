// Direct messages (2.3): only with someone you share a server with, one
// conversation per pair, only its two people (not even Admins) can see it;
// previews and unread; notifications whatever the server levels; your own
// messages only for edit and delete; no threads or mentions; it carries on
// after you stop sharing a server; deactivated people are hidden.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, connect, emit, sleep, setRank } from './helpers.mjs'

const P = 'it-dms'
await cleanupLeftovers(P)

const A = await signUp(P, 'a', 'Ada Lovelace'), B = await signUp(P, 'b', 'Bea Smith'), C = await signUp(P, 'c', 'Cal Stranger'),
  D = await signUp(P, 'd', 'Dee Gone'), X = await signUp(P, 'admin', 'Xi Admin')
const users = [A, B, C, D, X]
const sockets = []

try {
  const serverId = (await http(A.cookie, 'POST', '/api/servers', { name: 'Shared Place' })).json.server.id
  await joinByInvite(A, serverId, B, D)
  await setRank(X.id, 'admin')
  // Bea has the server muted: DMs still reach her.
  await http(B.cookie, 'PUT', `/api/users/me/notifications/${serverId}`, { level: 'nothing' })
  await query(`update "user" set deactivated_at = now() where id = $1`, [D.id])

  // ------------------------------------------------------------ who
  const people = (await http(A.cookie, 'GET', '/api/dms/people')).json.people
  check('people you share a server with, and where', [['Bea Smith'], ['Shared Place']], [people.map((p) => p.name), people[0]?.servers])
  check('search them', ['Bea Smith'], (await http(A.cookie, 'GET', '/api/dms/people?q=bea')).json.people.map((p) => p.name))
  const open = (who, userId) => http(who.cookie, 'POST', '/api/dms', { userId })
  check('not yourself', 400, (await open(A, A.id)).status)
  check('not someone you share no server with', 403, (await open(A, C.id)).status)
  // (0.10.0 F9a, S118: a deactivated account and an id that's no one's read as a stranger does, byte for byte; a 404 told
  // an account that exists from one that doesn't)
  const said = async (id) => { const r = await open(A, id); return `${r.status} ${JSON.stringify(r.json)}` }
  const stranger = await said(C.id)
  check('not someone deactivated, nor an id that\'s no one\'s: each reads as a stranger', [true, stranger, stranger],
    [stranger.startsWith('403 '), await said(D.id), await said(crypto.randomUUID())])
  const first = await open(A, B.id)
  check('start one', 201, first.status)
  const dm = first.json.channelId
  check('one conversation per pair', [dm, dm], [(await open(A, B.id)).json.channelId, (await open(B, A.id)).json.channelId])

  // ------------------------------------------------------------ talking
  const [aS, bS, cS, xS] = [await connect(A), await connect(B), await connect(C), await connect(X)]
  sockets.push(aS, bS, cS, xS)
  const seen = { bNotes: [], bActivity: [] }
  bS.on('notification', (n) => seen.bNotes.push(n))
  bS.on('channel:activity', (a) => seen.bActivity.push(a))
  check('its two people can follow it', [true, true], [(await emit(aS, 'channel:join', { channelId: dm })).success, (await emit(bS, 'channel:join', { channelId: dm })).success])
  check('nobody else can', [false, false], [(await emit(cS, 'channel:join', { channelId: dm })).success, (await emit(xS, 'channel:join', { channelId: dm })).success])
  const send = (s, content, extra = {}) => emit(s, 'message:send', { channelId: dm, content, nonce: crypto.randomUUID(), ...extra })
  const hi = await send(aS, `Hey <@${B.id}>, did the drive sync?`)
  await sleep(400)
  check('send', true, hi.success)
  check('it arrives live, with no mentions', [true, 0], [bS.received.messages.some((m) => m.id === hi.messageId), bS.received.messages.find((m) => m.id === hi.messageId)?.mentions.length ?? 0])
  check('she is notified even with the server muted', [1, true, null, 'Ada Lovelace'], [seen.bNotes.length, seen.bNotes[0]?.dm, seen.bNotes[0]?.serverId, seen.bNotes[0]?.channelName])
  check('and her list hears about it', [true], [seen.bActivity.some((a) => a.channelId === dm && a.serverId === null)])
  check('outsiders cannot send', false, (await emit(cS, 'message:send', { channelId: dm, content: 'hi', nonce: crypto.randomUUID() })).success)
  check('no threads in DMs', false, (await send(bS, 'reply?', { parentId: hi.messageId })).success)

  // ------------------------------------------------------------ the list
  const list = async (who) => (await http(who.cookie, 'GET', '/api/dms')).json.conversations
  const bList = await list(B)
  check('her conversations', [1, 'Ada Lovelace', true, A.id], [bList.length, bList[0]?.person.name, bList[0]?.unread, bList[0]?.lastAuthorId])
  // Raw SQL times used to come back with no zone, read by browsers as local time.
  check('times carry their zone', [true, true], [/Z$/.test(bList[0]?.lastAt ?? ''), /Z$/.test((await http(B.cookie, 'GET', `/api/servers/${serverId}/channels`)).json.channels?.[0]?.lastReadAt ?? '')])
  check('read it', 204, (await http(B.cookie, 'POST', `/api/dms/${dm}/read`)).status)
  check('read now', false, (await list(B))[0]?.unread)
  check('his own last message is not unread for him', false, (await list(A))[0]?.unread)
  const history = await http(B.cookie, 'GET', `/api/dms/${dm}/messages`)
  check('history', [200, 1], [history.status, history.json.messages.length])
  check('outsiders and Admins get nothing', [404, 404, 404], [
    (await http(C.cookie, 'GET', `/api/dms/${dm}/messages`)).status,
    (await http(X.cookie, 'GET', `/api/dms/${dm}/messages`)).status,
    (await http(X.cookie, 'GET', `/api/dms/${dm}`)).status,
  ])
  check('the conversation, with who', ['Bea Smith', true], await http(A.cookie, 'GET', `/api/dms/${dm}`).then((r) => [r.json?.person?.name, r.json?.person?.online]))

  // ------------------------------------------------------------ editing
  check('only your own messages', [403, 403], [
    (await http(B.cookie, 'PATCH', `/api/dms/${dm}/messages/${hi.messageId}`, { content: 'hacked' })).status,
    (await http(B.cookie, 'DELETE', `/api/dms/${dm}/messages/${hi.messageId}`)).status,
  ])
  check('edit yours', [200, 'Hey, did the drive sync?'], await http(A.cookie, 'PATCH', `/api/dms/${dm}/messages/${hi.messageId}`, { content: 'Hey, did the drive sync?' }).then((r) => [r.status, r.json?.message?.content]))
  check('delete yours', 204, (await http(A.cookie, 'DELETE', `/api/dms/${dm}/messages/${hi.messageId}`)).status)

  // ------------------------------------------------------------ after the server
  await http(B.cookie, 'DELETE', `/api/servers/${serverId}/leave`)
  check('no longer sharing a server, it carries on', true, (await send(aS, 'Still there?')).success)
  check('and still opens', 200, (await open(A, B.id)).status)
  await query(`update "user" set deactivated_at = now() where id = $1`, [B.id])
  check('a deactivated person is hidden', [0, 404], [(await list(A)).length, (await http(A.cookie, 'GET', `/api/dms/${dm}`)).status])
  await query(`update "user" set deactivated_at = null where id = $1`, [B.id])

  // ------------------------------------------------------------ 0.10.0 E3-5 slice 5: deleted encrypted messages in a range
  // (decision E-D5: a device asks only for a skip in a sender's counter its listing doesn't explain; the counts are of
  // encrypted rows the instance holds deleted strictly between the two ends, by author, for the conversation's people only)
  {
    const row = async (author, { sealed = true, gone = false, at }) => (await query(`insert into messages (nonce, channel_id, author_id, content, e2ee_epoch, deleted_at, created_at) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [crypto.randomUUID(), dm, author.id, gone ? '' : sealed ? '3.AAAA' : 'plain', sealed ? 1 : null, gone ? new Date(at.getTime() + 1) : null, at]))[0].id
    const t0 = Date.now() - 60_000
    const ids = []
    // (fix round 1, N5: counted from when the asker joined; both joined before these rows)
    await query(`update dm_participants set joined_at = now() - interval '1 hour' where channel_id = $1`, [dm])
    // A1 a(deleted sealed) b(deleted sealed) B(deleted sealed) a(deleted plain) A2 b(deleted sealed) A3
    const plan = [[A, {}], [A, { gone: true }], [A, { gone: true }], [B, { gone: true }], [A, { gone: true, sealed: false }], [A, {}], [A, { gone: true }], [A, {}]]
    for (const [k, [u, o]] of plan.entries()) ids.push(await row(u, { ...o, at: new Date(t0 + k * 1000) }))
    const ask = (who, ranges) => http(who.cookie, 'GET', `/api/dms/${dm}/deleted?ranges=${ranges.map(([a, b]) => `${ids[a]}:${ids[b]}`).join(',')}`)
    const got = await ask(B, [[0, 5], [5, 7], [0, 7], [7, 0]])
    const of = (r) => Object.fromEntries((r?.deleted ?? []).map((d) => [d.authorId === A.id ? 'A' : d.authorId === B.id ? 'B' : '?', d.n]).sort(([x], [y]) => x.localeCompare(y)))
    console.log(`  deleted between: ${JSON.stringify(got.json?.ranges?.map(of))}`)
    check('E3-5 (slice 5): deleted encrypted messages strictly between two of a conversation\'s messages, by author; plain ones and the ends not counted, a backwards range none',
      [200, [{ A: 2, B: 1 }, { A: 1 }, { A: 3, B: 1 }, {}]], [got.status, got.json?.ranges?.map(of)])
    const fromStart = await http(B.cookie, 'GET', `/api/dms/${dm}/deleted?ranges=:${ids[5]}`)
    check('E3-5 (slice 5): a range from the conversation\'s start (":b") counts every encrypted deleted message before b', [200, { A: 2, B: 1 }], [fromStart.status, of(fromStart.json?.ranges?.[0])])
    const many = Array.from({ length: 51 }, () => [0, 7])
    check('E3-5 (slice 5): someone outside the conversation gets 404; more than 50 ranges, or a range that isn\'t two ids, 400; 50 are answered',
      [404, 400, 400, 200, 50], [(await ask(C, [[0, 7]])).status, (await ask(B, many)).status, (await http(B.cookie, 'GET', `/api/dms/${dm}/deleted?ranges=${ids[0]}`)).status,
        ...await ask(B, many.slice(1)).then((r) => [r.status, r.json?.ranges?.length])])
    // (fix round 1, C5: one range asked twice is answered twice, read once. Fix round 2, R2-S1: counted from the range's
    // start whenever the asker joined, round 1's N5 taken back)
    const twice = await ask(B, [[0, 7], [0, 7]])
    check('E3-5 fix round 1 (C5): a range asked twice in one request is answered for each', [200, [{ A: 3, B: 1 }, { A: 3, B: 1 }]], [twice.status, twice.json?.ranges?.map(of)])
    await query(`update dm_participants set joined_at = $3 where channel_id = $1 and user_id = $2`, [dm, B.id, new Date(t0 + 4500)])
    const later = await ask(B, [[0, 7]])
    check('E3-5 fix round 2 (R2-S1): counted from the range\'s start whenever the asker joined (Bea "joined" between the 4th and 5th rows; fix round 1: { A: 1 })', [200, { A: 3, B: 1 }], [later.status, of(later.json?.ranges?.[0])])
    await query(`update dm_participants set joined_at = now() - interval '1 hour' where channel_id = $1`, [dm])
    // (fix round 2, R2-S1, the reader's probe-r2-rejoin: a member taken out of a group and added back. The history is served
    // from the group's start and the device opens what it held keys for, so a skip over a message deleted in the first
    // membership is explained as before)
    {
      const groupPlace = (await http(A.cookie, 'POST', '/api/servers', { name: 'Group place' })).json.server.id
      await joinByInvite(A, groupPlace, B, X)
      const made = await http(A.cookie, 'POST', '/api/dms/groups', { userIds: [B.id, X.id] })
      const g = made.json?.channelId ?? made.json?.channel?.id ?? made.json?.id
      if (!g) throw new Error(`the group wasn't made: ${made.status} ${JSON.stringify(made.json)}`)
      await query(`update dm_participants set joined_at = now() - interval '1 hour' where channel_id = $1`, [g])
      const t1 = Date.now() - 30 * 60_000
      const grow = async (k, gone) => (await query(`insert into messages (nonce, channel_id, author_id, content, e2ee_epoch, deleted_at, created_at) values ($1, $2, $3, $4, 1, $5, $6) returning id`,
        [crypto.randomUUID(), g, A.id, gone ? '' : '3.AAAA', gone ? new Date(t1 + k * 1000 + 1) : null, new Date(t1 + k * 1000)]))[0].id
      const gids = [await grow(0, false), await grow(1, true), await grow(2, false)]
      const gask = async () => (await http(B.cookie, 'GET', `/api/dms/${g}/deleted?ranges=${gids[0]}:${gids[2]}`)).json?.ranges?.[0]?.deleted?.map((d) => d.n) ?? []
      const first = await gask()
      const rm = await http(A.cookie, 'DELETE', `/api/dms/${g}/members/${B.id}`)
      const add = await http(A.cookie, 'POST', `/api/dms/${g}/members`, { userIds: [B.id] })
      const again = await gask()
      const served = ((await http(B.cookie, 'GET', `/api/dms/${g}/messages`)).json?.messages ?? []).filter((m) => gids.includes(m.id)).length
      check('E3-5 fix round 2 (R2-S1): a member taken out of a group and added back is told of the message deleted in their first membership, whose history they\'re served (fix round 1: [] after the re-add)',
        [made.status, [1], rm.status, add.status, [1], 2], [made.status, first, rm.status, add.status, again, served])
    }
    // (fix round 1, C5: past DELETED_COUNT_MAX (1,000) deleted in a range, the instance answers `more` and reads no further)
    await query(`insert into messages (nonce, channel_id, author_id, content, e2ee_epoch, deleted_at, created_at)
      select gen_random_uuid(), $1, $2, '', 1, now(), $3::timestamptz + (g * interval '1 microsecond') from generate_series(1, 1005) g`, [dm, A.id, new Date(t0 + 6500)])
    const lots = await ask(B, [[0, 7], [0, 5]])
    check('E3-5 fix round 1 (C5): a range with more than 1,000 deleted says `more` (counts of the first 1,001); one beside it with few is counted as before',
      [200, [true, 1001], [undefined, { A: 2, B: 1 }]], [lots.status, [lots.json?.ranges?.[0]?.more, (lots.json?.ranges?.[0]?.deleted ?? []).reduce((t, d) => t + d.n, 0)], [lots.json?.ranges?.[1]?.more, of(lots.json?.ranges?.[1])]])
    await query(`delete from messages where channel_id = $1 and created_at > $2::timestamptz and created_at < $3::timestamptz and content = '' and author_id = $4`, [dm, new Date(t0 + 6400), new Date(t0 + 6600), A.id])
    const other = (await query(`select channel_id from dm_participants where user_id = $1 and channel_id <> $2 limit 1`, [A.id, dm]))[0]?.channel_id
    if (other) check('E3-5 (slice 5): an end in another conversation counts nothing', [], (await http(A.cookie, 'GET', `/api/dms/${other}/deleted?ranges=${ids[0]}:${ids[7]}`)).json?.ranges?.[0]?.deleted)
    else console.log('  (no other conversation of Ada\'s here: the other-conversation check not run)')
    await query(`delete from messages where id = any($1)`, [ids])
  }
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  await query(`update "user" set deactivated_at = null where id = any($1)`, [[B.id, D.id]])
  for (const u of users) {
    for (const s of await query(`select id from servers where owner_id = $1`, [u.id])) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
}
await finish()
