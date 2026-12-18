// Continue without encryption (1.0.0, batch 100-no-e2ee, slice 3): POST /api/dms/:channelId/unencrypted. Encrypted
// messages aren't in this version, so nothing can be sent or called in an encrypted conversation; whoever may switch its
// encryption (either person in a DM, whoever started a group, any member of a group whose starter is gone) switches it off. One line for everyone in it, an
// `unencrypted` event marked `unavailable`, told live; nothing sealed changes (its messages, its group and keys, the
// stored sealed turn-off and the epoch it was turned on at). Someone outside it is answered 404, as for every other
// route of a conversation; a group's other members 403 NOT_STARTER while its starter is still in it with an account that
// works (fix round 1, S-1: deactivated, being deleted, deleted or gone from the group, any member may); a conversation that isn't encrypted 409. Two at
// once give one line, thirty conversations at once one line each, a send in flight finishes first, and an encrypted
// call still running there (between apps of 0.10.2) ends.
import { createRequire } from 'node:module'
import { REPO, check, cleanupLeftovers, connect, deleteAccount, emit, envVar, finish, http, joinByInvite, listenAll, query, signUp, sleep } from './helpers.mjs'

const P = 'it-no-e2ee-go'
await cleanupLeftovers(P)
const serverRequire = createRequire(`${REPO}/apps/server/package.json`)
const pg = serverRequire('pg')
const redis = new (serverRequire('ioredis'))(envVar('REDIS_URL') ?? 'redis://localhost:6379')

const A = await signUp(P, 'a', 'Ada Starter'), B = await signUp(P, 'b', 'Bea Other'), C = await signUp(P, 'c', 'Cal Outside')
const crowd = await Promise.all(Array.from({ length: 30 }, (_, i) => signUp(P, `m${i}`, `Member ${i}`)))
// Starters of groups who then can't continue them (fix round 1, S-1)
const gone = await Promise.all(['deact', 'erasing', 'deleted', 'left'].map((k) => signUp(P, `g-${k}`, `Gone ${k}`)))
const users = [A, B, C, ...crowd, ...gone]
const sockets = []

const KEPT = ['e2ee_devices', 'e2ee_backups', 'e2ee_key_packages', 'e2ee_package_keys', 'e2ee_commits', 'e2ee_groups', 'e2ee_welcomes', 'e2ee_epoch_keys', 'e2ee_signer_books', 'e2ee_sealed']
// What may not change, of these conversations: every e2ee table, their sealed messages, and their e2ee columns but
// `encryption` (its own check)
async function kept(ids) {
  const out = {}
  for (const t of KEPT) out[t] = (await query(`select count(*)::int n, coalesce(md5(string_agg(t::text, '|' order by t::text)), '') h from ${t} t where channel_id = any($1)`, [ids]).catch(() => query(`select count(*)::int n, coalesce(md5(string_agg(t::text, '|' order by t::text)), '') h from ${t} t`)))[0]
  out.sealed = (await query(`select count(*)::int n, coalesce(md5(string_agg(id::text || content || e2ee_epoch::text, '|' order by id)), '') h from messages where e2ee_epoch is not null and channel_id = any($1)`, [ids]))[0]
  out.columns = (await query(`select coalesce(md5(string_agg(id::text || e2ee_format::text || coalesce(e2ee_off_event::text, '-') || coalesce(e2ee_on_epoch::text, '-'), '|' order by id)), '') h from channels where id = any($1)`, [ids]))[0]
  return out
}
const SEALED = () => `3.${Buffer.alloc(64, 7).toString('base64')}`
const go = (who, channelId) => http(who.cookie, 'POST', `/api/dms/${channelId}/unencrypted`)
const codeOf = (r) => `${r.status} ${r.json?.code ?? ''}`.trim()
const lines = (channelId) => query(`select author_id, event from messages where channel_id = $1 and event->>'kind' = 'unencrypted' order by created_at`, [channelId])
const encryption = async (channelId) => (await query(`select encryption from channels where id = $1`, [channelId]))[0]?.encryption
const send = (s, channelId, content) => emit(s, 'message:send', { channelId, content, nonce: crypto.randomUUID() })
const until = async (test, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await test()) return true; await sleep(50) } return false }

try {
  const serverId = (await http(A.cookie, 'POST', '/api/servers', { name: 'Continue here' })).json.server.id
  await joinByInvite(A, serverId, B, C, ...crowd, ...gone)
  const open = async (who, other) => (await http(who.cookie, 'POST', '/api/dms', { userId: other.id })).json.channelId
  // An encrypted conversation as 0.10.2 left it: a sealed message, a stored sealed turn-off from an earlier time it went
  // off, and the epoch it was turned on at again
  const dm = await open(A, B)
  const sealedMsg = (await query(`insert into messages (nonce, channel_id, author_id, content, e2ee_epoch) values ($1, $2, $3, $4, 2) returning id`, [crypto.randomUUID(), dm, A.id, SEALED()]))[0].id
  const turnOff = (await query(`insert into e2ee_sealed (channel_id, author_id, epoch, content) values ($1, $2, 1, $3) returning id`, [dm, A.id, SEALED()]))[0].id
  await query(`update channels set encryption = 'on', e2ee_format = 3, e2ee_on_epoch = 2, e2ee_off_event = $2 where id = $1`, [dm, turnOff])
  // A group of ten (GROUP_MAX) Ada started with Bea and eight more, encrypted
  const nine = crowd.slice(0, 8)
  const group = (await http(A.cookie, 'POST', '/api/dms/groups', { userIds: [B.id, ...nine.map((m) => m.id)] })).json.channelId
  await query(`update channels set encryption = 'on', e2ee_format = 3 where id = $1`, [group])
  await query(`insert into messages (nonce, channel_id, author_id, content, e2ee_epoch) values ($1, $2, $3, $4, 1)`, [crypto.randomUUID(), group, B.id, SEALED()])
  const offDm = await open(A, crowd[29]), waitingDm = await open(B, crowd[29])
  await query(`update channels set encryption = 'waiting' where id = $1`, [waitingDm])
  const mine = [dm, group, offDm, waitingDm]
  const before = await kept(mine)

  const aS = listenAll(await connect(A)), bS = listenAll(await connect(B)), cS = listenAll(await connect(C))
  const groupSockets = await Promise.all(nine.map((m) => connect(m).then(listenAll)))
  sockets.push(aS, bS, cS, ...groupSockets)
  // (each opens the conversation, as the app does: its lines come to the conversation's room)
  for (const s of [aS, bS]) await emit(s, 'channel:join', { channelId: dm })
  for (const s of [aS, bS, ...groupSockets]) await emit(s, 'channel:join', { channelId: group })
  check('someone outside can\'t open it', false, (await emit(cS, 'channel:join', { channelId: dm })).success)

  // ------------------------------------------------------------ who may
  check('an encrypted conversation takes no plain message and no call before', ['ENCRYPTED_ONLY', 403],
    [(await send(bS, dm, 'before')).code, (await http(B.cookie, 'POST', `/api/dms/${dm}/call`)).status])
  const outside = await go(C, dm)
  check('someone outside the conversation: 404, as for any route of a conversation not theirs', [404, 'on', 0], [outside.status, await encryption(dm), (await lines(dm)).length])
  check('…nor by a server channel\'s id', 404, (await go(A, (await query(`select id from channels where server_id = $1 limit 1`, [serverId]))[0].id)).status)
  check('…nor by an id that isn\'t one', 404, (await go(A, 'not-a-conversation')).status)
  const notStarter = await go(B, group)
  check('a group\'s member who didn\'t start it, its starter still in it: 403 NOT_STARTER with words that say who, and it stays on with no line', ['403 NOT_STARTER', 'In a group, whoever started it continues it without encryption.', 'on', 0],
    [codeOf(notStarter), notStarter.json?.message, await encryption(group), (await lines(group)).length])
  const notOn = await go(A, offDm)
  check('a conversation that isn\'t encrypted: 409 NOT_ENCRYPTED, and no line', ['409 NOT_ENCRYPTED', 'This conversation isn’t encrypted.', 0], [codeOf(notOn), notOn.json?.message, (await lines(offDm)).length])
  check('signed out: 401', 401, (await http(null, 'POST', `/api/dms/${dm}/unencrypted`)).status)

  // ------------------------------------------------------------ a send in flight waits for nothing, and it waits for that
  // (a plain send holds the conversation's row `for share` inside its transaction, lib/e2eeSend.ts: held here the same way)
  const holder = new pg.Client({ connectionString: envVar('DATABASE_URL') })
  await holder.connect()
  await holder.query('begin')
  await holder.query(`select encryption from channels where id = $1 for share`, [dm])
  let settled = null
  const both = Promise.all([go(A, dm), go(B, dm)]).then((r) => { settled = Date.now(); return r })
  await sleep(600)
  check('while a send holds the conversation, Continue waits (and nothing has changed)', [null, 'on', 0], [settled, await encryption(dm), (await lines(dm)).length])
  const released = Date.now()
  await holder.query('commit')
  await holder.end()
  const answers = await both
  check('…then it goes, once the send is done', true, settled >= released)

  // ------------------------------------------------------------ two at once
  check('the two people at once: one 200 {encryption: off}, the other 409', ['200', '409 NOT_ENCRYPTED'], answers.map(codeOf).sort())
  check('…and the one answered 200 says off', 'off', answers.find((r) => r.status === 200)?.json?.encryption)
  const dmLines = await lines(dm)
  check('one line, `unencrypted` marked unavailable, by whoever was answered 200', [1, { kind: 'unencrypted', unavailable: true }, [A.id, B.id][answers.findIndex((r) => r.status === 200)]],
    [dmLines.length, dmLines[0]?.event, dmLines[0]?.author_id])
  check('the conversation is off', 'off', await encryption(dm))
  check('its stored sealed turn-off, its turned-on epoch and its sealed message are as they were', [turnOff, 2, 1],
    [...Object.values((await query(`select e2ee_off_event, e2ee_on_epoch from channels where id = $1`, [dm]))[0]), (await query(`select count(*)::int n from messages where id = $1 and e2ee_epoch = 2`, [sealedMsg]))[0].n])
  await until(() => bS.heard.some(([e]) => e === 'dms:changed') && aS.heard.some(([e, p]) => e === 'message:new' && p.event?.kind === 'unencrypted'))
  for (const [who, s] of [['Ada', aS], ['Bea', bS]]) {
    check(`${who} hears it live: e2ee:conversation off, the line, and their list changed`, [true, true, true],
      [s.heard.some(([e, p]) => e === 'e2ee:conversation' && p.channelId === dm && p.encryption === 'off'),
        s.heard.some(([e, p]) => e === 'message:new' && p.channelId === dm && p.event?.kind === 'unencrypted' && p.event?.unavailable === true),
        s.heard.some(([e]) => e === 'dms:changed')])
  }
  check('someone outside it hears none of it', [], cS.heard.filter(([e, p]) => p?.channelId === dm || e === 'dms:changed').map(([e]) => e))
  check('a second Continue there: 409', '409 NOT_ENCRYPTED', codeOf(await go(A, dm)))

  // ------------------------------------------------------------ after it: a plain message, a reaction, a call
  const sent = await send(bS, dm, 'plain again')
  check('a plain message goes, stored plain', [true, null], [!!sent.messageId, ((await query(`select e2ee_epoch from messages where id = $1`, [sent.messageId ?? '00000000-0000-0000-0000-000000000000']))[0] ?? { e2ee_epoch: 'missing' }).e2ee_epoch])
  check('a reaction to it goes', 204, (await http(A.cookie, 'PUT', `/api/messages/${sent.messageId}/reactions/${encodeURIComponent('👍')}`)).status)
  const callAfter = await http(A.cookie, 'POST', `/api/dms/${dm}/call`)
  check('a call starts, plain', [200, false], [callAfter.status, !!callAfter.json?.call?.encrypted])
  await http(A.cookie, 'POST', `/api/dms/${dm}/call/cancel`).catch(() => {})
  await http(A.cookie, 'POST', `/api/dms/${dm}/call/leave`).catch(() => {})

  // ------------------------------------------------------------ a group: its starter, the other nine see it live
  const groupGo = await go(A, group)
  check('the group\'s starter continues it: 200 off, one line', [200, 'off', 1], [groupGo.status, await encryption(group), (await lines(group)).length])
  await until(() => groupSockets.every((s) => s.heard.some(([e, p]) => e === 'message:new' && p.channelId === group && p.event?.kind === 'unencrypted')))
  check('each of the other nine sees the line live (Bea and eight more)', 9,
    [bS, ...groupSockets].filter((s) => s.heard.some(([e, p]) => e === 'message:new' && p.channelId === group && p.event?.unavailable === true)).length)
  check('and a member sends there now', true, !!(await send(groupSockets[3], group, 'group in the clear')).messageId)

  // ------------------------------------------------------------ waiting
  const waitingGo = await go(B, waitingDm)
  check('a conversation waiting for its keys: off, one line', [200, 'off', 1], [waitingGo.status, await encryption(waitingDm), (await lines(waitingDm)).length])

  check('nothing sealed, no e2ee row and no e2ee column but `encryption` changed in any of them', before, await kept(mine))

  // ------------------------------------------------------------ an encrypted call still running there ends
  // (a call of 0.10.2's apps, started in an encrypted conversation: stored `encrypted`. 1.0.0 starts none, so it's made
  // here as a plain call marked encrypted, in a conversation set on)
  const callDm = await open(crowd[10], crowd[11])
  const started = await http(crowd[10].cookie, 'POST', `/api/dms/${callDm}/call`)
  const key = `dmcall:${callDm}`
  const stored = JSON.parse(await redis.get(key) ?? 'null')
  check('(a call is running there)', [200, true], [started.status, !!stored])
  await redis.set(key, JSON.stringify({ ...stored, encrypted: true }), 'KEEPTTL')
  await query(`update channels set encryption = 'on' where id = $1`, [callDm])
  check('Continue there: 200', 200, (await go(crowd[11], callDm)).status)
  const ended = await until(async () => !(await redis.get(key)))
  const callLine = (await query(`select event from messages where channel_id = $1 and event->>'kind' = 'call'`, [callDm]))[0]?.event
  check('the encrypted call ended, its line saying encryption was turned off', [true, 'unencrypted', true], [ended, callLine?.call?.reason, !!callLine?.call?.endedAt])

  // ------------------------------------------------------------ thirty conversations at once, both people pressing
  const pairs = []
  for (let i = 0; i < 30; i++) pairs.push([crowd[i], crowd[(i + 1) % 30]])
  const thirty = []
  for (const [x, y] of pairs) thirty.push(await open(x, y))
  // (the call's conversation is among these: (10, 11); it's off already, so it's set on again with the rest)
  await query(`update channels set encryption = 'on' where id = any($1)`, [thirty])
  const many = await Promise.all(pairs.flatMap(([x, y], i) => [go(x, thirty[i]), go(y, thirty[i])]))
  const each = await query(`select c.id, c.encryption, (select count(*)::int from messages m where m.channel_id = c.id and m.event->>'kind' = 'unencrypted' and m.created_at > now() - interval '1 minute' and (m.event->>'unavailable')::boolean) n from channels c where c.id = any($1)`, [thirty])
  check('thirty conversations, both people at once: 30 answered 200 and 30 409', [30, 30], [many.filter((r) => r.status === 200).length, many.filter((r) => r.status === 409).length])
  check('…each off, with exactly one new line', 30, each.filter((r) => r.encryption === 'off' && r.n === (r.id === callDm ? 2 : 1)).length)
  // ------------------------------------------------------------ hasSealed: any encrypted message stored (fix round 1, S1)
  // The app warns on leaving a group by it: not by the switch (a group `waiting` never had one) nor by the newest message
  // (one turned off in 0.10.x may hold them further back)
  const waitingGroup = (await http(B.cookie, 'POST', '/api/dms/groups', { userIds: [crowd[21].id, crowd[22].id] })).json.channelId
  await query(`update channels set encryption = 'waiting' where id = $1`, [waitingGroup])
  await send(bS, waitingGroup, 'plain while waiting')
  const listed = async (who) => Object.fromEntries((await http(who.cookie, 'GET', '/api/dms')).json.conversations.map((c) => [c.channelId, c]))
  const bList = await listed(B), aList = await listed(A)
  check('hasSealed: a waiting group with only plain messages false; the group continued, its newest plain but a sealed one stored, true (lastEncrypted false); a DM continued with a sealed one true; one only ever plain false; one continued while waiting (a line, nothing sealed) false',
    [false, true, false, true, false, false],
    [bList[waitingGroup]?.hasSealed, bList[group]?.hasSealed, bList[group]?.lastEncrypted, aList[dm]?.hasSealed, aList[offDm]?.hasSealed, bList[waitingDm]?.hasSealed])

  // ------------------------------------------------------------ a group whose starter can't continue it (fix round 1, S-1)
  // In 1.0.0 nothing goes in an encrypted group until someone continues it, so when its starter can't, any member still
  // in it may: the starter deactivated, being deleted (erasing_at, before the erasure job removes the account), deleted
  // (owner_id set null when the account's row goes), or no longer a participant
  const [deact, erasing, deleted, left] = gone
  const goneGroup = async (starter) => {
    const id = (await http(starter.cookie, 'POST', '/api/dms/groups', { userIds: [B.id, crowd[20].id] })).json.channelId
    await query(`update channels set encryption = 'on', e2ee_format = 3 where id = $1`, [id])
    return id
  }
  const gDeact = await goneGroup(deact), gErasing = await goneGroup(erasing), gDeleted = await goneGroup(deleted), gLeft = await goneGroup(left)
  check('(while each starter is in their group, a member is refused: 403 NOT_STARTER)', Array(4).fill('403 NOT_STARTER'),
    await Promise.all([gDeact, gErasing, gDeleted, gLeft].map(async (g) => codeOf(await go(B, g)))))
  const continued = async (label, g, who) => {
    const r = await go(who, g)
    const made = await lines(g)
    check(`a starter ${label}: a member continues the group, 200 off, one line in the member's name`, [200, 'off', 1, who.id],
      [r.status, await encryption(g), made.length, made[0]?.author_id])
  }
  await query(`update "user" set deactivated_at = now() where id = $1`, [deact.id])
  await continued('deactivated', gDeact, B)
  // (set here, not through Delete account, so the account is still there being deleted: the erasure job, which looks
  // every minute, could take it, and then it's the deleted case below; it's cleared at once after)
  await query(`update "user" set erasing_at = now() where id = $1`, [erasing.id])
  await continued('being deleted', gErasing, crowd[20])
  await query(`update "user" set erasing_at = null where id = $1`, [erasing.id])
  await query(`delete from dm_participants where channel_id = $1 and user_id = $2`, [gLeft, left.id])
  check('(the starter who\'s no longer in the group is still its owner_id)', left.id, (await query(`select owner_id from channels where id = $1`, [gLeft]))[0]?.owner_id)
  await continued('no longer in the group', gLeft, crowd[20])
  await deleteAccount(deleted)
  check('(the deleted starter\'s account goes: the group\'s owner_id is null)', true,
    await until(async () => (await query(`select owner_id from channels where id = $1`, [gDeleted]))[0]?.owner_id === null, 30000))
  await continued('deleted', gDeleted, B)
  check('…and someone outside such a group still can\'t: 404', 404, (await go(C, gDeleted)).status)
  await query(`update "user" set deactivated_at = null where id = $1`, [deact.id])
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
  await redis.quit()
}
await finish()
