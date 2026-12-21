// Posting a held message when something fails, and when several answer it at once (1.0.1). It stops waiting in the same
// transaction that writes the message: one that can't be written still waits, and one that was written is answered as
// posted even when a step after it failed. Before, it was marked posted first, and a failure then left it in neither
// the channel nor the queue.
//
// The failures are made in the database, by triggers that know only this suite's own words and people.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep, T, seededRole } from './helpers.mjs'

const P = 'it-heldpost'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Held Owner'), Mo = await signUp(P, 'mod', 'Held Mod'), A = await signUp(P, 'a', 'Rafe Held')
const users = [O, Mo, A]
const sockets = []
const fn = `it_heldpost_${T}`
let serverId
try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: `Held ${T}` })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`
  const general = created.defaultChannelId
  await joinByInvite(O, serverId, Mo, A)
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  await http(O.cookie, 'PUT', `${base}/roles/${seededRole(roles, 'proctor').id}/members/${Mo.id}`)
  await query(`update server_members set joined_at = now() - interval '2 hours' where server_id = $1`, [serverId])
  await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: false })
  await http(O.cookie, 'POST', `${base}/filters`, { name: 'Giveaways', words: ['giveaway'], action: 'hold' })

  const sa = await connect(A), so = await connect(O)
  sockets.push(sa, so)
  for (const s of sockets) await emit(s, 'channel:join', { channelId: general })
  const send = (content, more = {}) => emit(sa, 'message:send', { channelId: general, content, nonce: crypto.randomUUID(), ...more })
  const hold = async (content, more) => (await send(content, more)).held.id
  const answer = (who, id) => http(who.cookie, 'POST', `${base}/held/${id}/post`)
  const waiting = async () => (await http(Mo.cookie, 'GET', `${base}/held`)).json.held.map((h) => h.id)
  const row = async (id) => (await query(`select status, message_id, handled_by_id from held_messages where id = $1`, [id]))[0]
  const written = async (content) => (await query(`select id from messages where channel_id = $1 and content = $2`, [general, content])).map((m) => m.id)
  const audited = async () => Number((await query(`select count(*) from audit_log where server_id = $1 and action = 'held.post'`, [serverId]))[0].count)

  // ------------------------------------------------------------ it fails before the message is written
  await query(`create function ${fn}() returns trigger language plpgsql as $$ begin raise exception 'made to fail by a suite'; end $$`)
  await query(`create trigger ${fn}_now before insert on messages for each row when (new.content like 'giveaway fails now %${T}') execute function ${fn}()`)
  await query(`create constraint trigger ${fn}_commit after insert on messages deferrable initially deferred for each row when (new.content like 'giveaway fails at commit %${T}') execute function ${fn}()`)
  for (const [when, name] of [['now', 'as it’s written'], ['at commit', 'as it’s committed']]) {
    const content = `giveaway fails ${when} ${T}`
    const id = await hold(content)
    const failed = await answer(Mo, id)
    check(`posting that fails ${name}: an error, nothing in the channel, and it still waits`, [500, 0, 'waiting', null, null, [id]],
      [failed.status, (await written(content)).length, ...Object.values(await row(id)), await waiting()])
    check('…and its sender still sees it waiting', [id], (await http(A.cookie, 'GET', `/api/channels/${general}/held`)).json.held.map((h) => h.id))
    await query(`drop trigger ${fn}_${when === 'now' ? 'now' : 'commit'} on messages`)
    const again = await answer(Mo, id)
    check('…posted when it’s answered again', [200, [again.json.messageId], 'posted', again.json.messageId, Mo.id, []],
      [again.status, await written(content), ...Object.values(await row(id)), await waiting()])
  }
  check('…each with one entry in the audit log', 2, await audited())

  // ------------------------------------------------------------ it fails after the message is written
  // (a reply's thread marked read for its sender is the first thing written after the message itself)
  const thread = (await send(`a thread ${T}`)).messageId
  await query(`create trigger ${fn}_after before insert or update on thread_reads for each row when (new.user_id = '${A.id}') execute function ${fn}()`)
  const late = `giveaway fails after ${T}`
  const lateId = await hold(late, { parentId: thread })
  const heard = []
  so.on('message:new', (m) => { if (m.content === late) heard.push(m.id) })
  const posted = await answer(Mo, lateId)
  const inChannel = await written(late)
  check('one that fails once the message is written is answered as posted', [200, 1, 'posted', inChannel[0], Mo.id], [posted.status, inChannel.length, ...Object.values(await row(lateId))])
  check('…with its message’s id, and one entry in the audit log', [inChannel[0], 3], [posted.json.messageId, await audited()])
  check('…and a second answer doesn’t post it again', [409, 1], [(await answer(O, lateId)).status, (await written(late)).length])
  await sleep(200)
  check('…heard in the channel once', inChannel, heard)
  await query(`drop trigger ${fn}_after on thread_reads`)

  // ------------------------------------------------------------ a nonce another message has
  const nonce = crypto.randomUUID()
  const sameId = await hold(`giveaway with its nonce ${T}`, { nonce })
  const first = await send(`an earlier message ${T}`, { nonce })
  const clash = await answer(Mo, sameId)
  check('one whose nonce another message took while it waited isn’t taken for that message', [true, 500, 'waiting', null], [!!first.messageId, clash.status, ...Object.values(await row(sameId)).slice(0, 2)])
  check('…and can still be refused', 204, (await http(Mo.cookie, 'POST', `${base}/held/${sameId}/refuse`, {})).status)

  // ------------------------------------------------------------ several answers at once
  const before = await audited()
  const ten = `giveaway ten answers ${T}`
  const tenId = await hold(ten)
  const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => answer(i % 2 ? O : Mo, tenId)))
  const by = answers.find((a) => a.status === 200)
  check('ten answers at once post it once', [1, 9, [by?.json.messageId], 1],
    [answers.filter((a) => a.status === 200).length, answers.filter((a) => a.status === 409).length, await written(ten), (await audited()) - before])

  let both = 0, neither = 0, other = 0
  for (let i = 0; i < 15; i++) {
    const content = `giveaway race ${i} ${T}`
    const id = await hold(content)
    const [p, r] = await Promise.all([answer(Mo, id), http(O.cookie, 'POST', `${base}/held/${id}/refuse`, {})])
    const inIt = (await written(content)).length, now = (await row(id)).status
    if (p.status === 200 && r.status === 204) both++
    if (p.status !== 200 && r.status !== 204) neither++
    if (inIt !== (now === 'posted' ? 1 : 0) || (p.status === 200) !== (now === 'posted')) other++
  }
  check('posted and refused at the same moment, 15 times: one of the two, and the channel agrees', [0, 0, 0], [both, neither, other])
} finally {
  await query(`drop function if exists ${fn}() cascade`)
  for (const s of sockets) s.close()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of users) await deleteAccount(u)
}
await finish()
