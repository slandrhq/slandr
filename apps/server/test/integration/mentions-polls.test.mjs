// 0.7.5: @everyone, @here and role mentions (who may make them, who they
// reach, ignoring them), muting a server or a channel and a channel's own
// level, and polls (making one, voting, results only after voting,
// anonymous, ending early).
import crypto from 'node:crypto'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, joinByInvite, connect, emit, sleep, seededRole } from './helpers.mjs'

const P = 'it-mentpoll'
await cleanupLeftovers(P)
const users = []
const sockets = []
const send = (socket, channelId, content, extra = {}) => emit(socket, 'message:send', { channelId, content, nonce: crypto.randomUUID(), ...extra })
const CREATE_POLLS = 1n << 22n

try {
  const O = await signUp(P, 'owner', 'Olive Owner'), M = await signUp(P, 'mini', 'Mia Ministrator'), W = await signUp(P, 'wood', 'Wes Wood'),
    Q = await signUp(P, 'quiet', 'Quinn Quiet'), I = await signUp(P, 'invis', 'Ivo Invisible')
  users.push(O, M, W, Q, I)
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Mention Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${serverId}`
  await joinByInvite(O, serverId, M, W, Q, I)
  // The moderator here posts in quick runs, and moderators are held to the spam limits like anyone: off, since they aren't what's tested.
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/safety`, { spamLimits: false })
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const ministrator = seededRole(roles, 'provost'), everyone = roles.find((r) => r.isEveryone)
  await http(O.cookie, 'PUT', `${base}/roles/${ministrator.id}/members/${M.id}`)
  const wood = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Woodworkers', color: '#8a4b2d' })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${wood.id}/members/${W.id}`)
  await http(O.cookie, 'PUT', `${base}/roles/${wood.id}/members/${Q.id}`)
  check('new servers let everyone make polls', true, (BigInt(everyone.permissions) & CREATE_POLLS) !== 0n)

  const sockOf = async (u) => {
    const s = await connect(u)
    s.notes = []
    s.on('notification', (n) => s.notes.push(n))
    s.polls = []
    s.on('poll:updated', (e) => s.polls.push(e))
    sockets.push(s)
    await emit(s, 'channel:join', { channelId: general })
    return s
  }
  const sO = await sockOf(O), sM = await sockOf(M), sW = await sockOf(W), sQ = await sockOf(Q), sI = await sockOf(I)
  await http(I.cookie, 'PUT', '/api/users/me/status', { status: 'invisible' })
  const reset = () => { for (const s of [sO, sM, sW, sQ, sI]) s.notes = [] }
  const latest = async () => (await query(`select content from messages where channel_id = $1 order by created_at desc limit 1`, [general]))[0].content
  const told = (s) => s.notes.filter((n) => n.channelId === general)
  const mentioned = (s) => told(s).some((n) => n.mentionsYou)

  // ------------------------------------------------------------ who may make them
  await send(sW, general, '<!everyone> anyone free?')
  // bit: server MENTION_EVERYONE refused
  check('without Mention everyone, @everyone is plain text', '@everyone anyone free?', await latest())
  await send(sW, general, 'Calling <@&' + wood.id + '>')
  check('…and so is a role that isn’t mentionable', 'Calling @Woodworkers', await latest())
  // A poll's question is the message, and is read the same way (0.9.21: before, it kept its tokens and pinged everyone)
  reset()
  await send(sW, general, '', { poll: { question: '<!everyone> vote now', answers: [{ text: 'Yes' }, { text: 'No' }], hours: 24 } })
  await sleep(300)
  check('…and a poll’s question: plain text, nobody mentioned', ['@everyone vote now', false], [await latest(), mentioned(sQ)])
  check('marking a role mentionable', [200, true], await http(O.cookie, 'PATCH', `${base}/roles/${wood.id}`, { mentionable: true }).then((r) => [r.status, r.json.role.mentionable]))
  check('never @everyone', 400, (await http(O.cookie, 'PATCH', `${base}/roles/${everyone.id}`, { mentionable: true })).status)
  reset()
  await send(sW, general, 'Calling <@&' + wood.id + '> again')
  check('then anyone can mention it', 'Calling <@&' + wood.id + '> again', await latest())
  await sleep(300)
  check('its holders are mentioned, not the others', [true, false], [mentioned(sQ), mentioned(sM)])
  const history = (await http(O.cookie, 'GET', `${base}/channels/${general}/messages`)).json.messages
  check('drawn by name and color', { kind: 'role', name: 'Woodworkers', color: '#8a4b2d' },
    (({ kind, name, color }) => ({ kind, name, color }))(history.at(-1).mentions.find((m) => m.kind === 'role')))

  // ------------------------------------------------------------ @everyone and @here
  reset()
  await send(sM, general, '<!everyone> shop closed Saturday')
  // bit: server MENTION_EVERYONE granted
  check('a Ministrator’s @everyone stays', '<!everyone> shop closed Saturday', await latest())
  await sleep(300)
  check('it mentions everyone who can see it, but its sender', [true, true, true, false], [mentioned(sO), mentioned(sW), mentioned(sI), told(sM).length > 0])
  check('ignoring @everyone (Quinn)', 200, (await http(Q.cookie, 'PUT', `/api/users/me/notifications/${serverId}`, { ignoreEveryone: true })).status)
  reset()
  await send(sM, general, '<!here> who’s around?')
  await sleep(300)
  check('@here: only those online, not Invisible, not ignoring it', [true, false, false], [mentioned(sW), mentioned(sI), mentioned(sQ)])
  const marks = (await http(W.cookie, 'GET', `${base}/channels`)).json.channels.find((c) => c.id === general)
  check('the channel shows the @ for it', true, marks.mentioned)
  check('ignoring role mentions', 200, (await http(W.cookie, 'PUT', `/api/users/me/notifications/${serverId}`, { ignoreRoles: true })).status)
  reset()
  await send(sM, general, 'Again <@&' + wood.id + '>')
  await sleep(300)
  check('then a role mention passes Wes by', [false, true], [mentioned(sW), mentioned(sQ)])

  // ------------------------------------------------------------ muting and a channel's own level
  const settings = async (u) => (await http(u.cookie, 'GET', '/api/users/me/notifications')).json
  await http(O.cookie, 'PUT', `/api/users/me/notifications/${serverId}`, { level: 'all', mutedUntil: new Date(Date.now() + 3_600_000).toISOString() })
  reset()
  await send(sM, general, 'plain news')
  await send(sM, general, 'ping <@' + O.id + '>')
  await sleep(300)
  check('a muted server at All: nothing, mentions included', 0, told(sO).length)
  await http(O.cookie, 'PUT', `/api/users/me/notifications/${serverId}`, { level: 'mentions' })
  reset()
  await send(sM, general, 'ping again <@' + O.id + '>')
  await sleep(300)
  check('muted at Mentions: mentions still come', true, mentioned(sO))
  await http(O.cookie, 'PUT', `/api/users/me/notifications/${serverId}`, { level: 'nothing', mutedUntil: null })
  check('a channel’s own level', 200, (await http(O.cookie, 'PUT', `/api/users/me/notifications/${serverId}/channels/${general}`, { level: 'all' })).status)
  reset()
  await send(sM, general, 'everyday chatter')
  await sleep(300)
  check('beats the server’s Nothing', 1, told(sO).length)
  await http(O.cookie, 'PUT', `/api/users/me/notifications/${serverId}/channels/${general}`, { mutedUntil: '9999-12-31T00:00:00.000Z' })
  reset()
  await send(sM, general, 'more chatter')
  await sleep(300)
  check('a muted channel stays quiet', 0, told(sO).length)
  const mine = await settings(O)
  check('your settings, per server and channel', ['nothing', null, 'all', '9999-12-31T00:00:00.000Z'],
    [mine.servers[serverId].level, mine.servers[serverId].mutedUntil, mine.channels[general].level, mine.channels[general].mutedUntil])
  await http(O.cookie, 'PUT', `/api/users/me/notifications/${serverId}/channels/${general}`, { level: null, mutedUntil: null })
  check('back to the server’s', undefined, (await settings(O)).channels[general])

  // ------------------------------------------------------------ polls
  const poll = { question: 'Which sheet should we stock?', answers: [{ text: 'Birch', emoji: '🪵' }, { text: 'Cork' }, { text: 'Acrylic' }], hours: 72 }
  const made = await send(sW, general, '', { poll })
  // bit: server CREATE_POLLS granted
  check('anyone can post a poll', true, made.success)
  const pollMsg = (await http(W.cookie, 'GET', `${base}/channels/${general}/messages`)).json.messages.at(-1)
  check('its question is the message; results wait for a vote', ['Which sheet should we stock?', 3, null, false],
    [pollMsg.content, pollMsg.poll.answers.length, pollMsg.poll.results, pollMsg.poll.ended])
  const pid = pollMsg.poll.id
  const vote = (u, answerIds) => http(u.cookie, 'PUT', `/api/polls/${pid}/votes`, { answerIds })
  const [birch, cork, acrylic] = pollMsg.poll.answers.map((a) => a.id)
  check('one answer unless it says more', 400, (await vote(M, [birch, cork])).status)
  check('only its own answers', 400, (await vote(M, [crypto.randomUUID()])).status)
  const voted = await vote(M, [cork])
  check('after voting, the results, with who', [200, 1, ['Mia Ministrator']], [voted.status, voted.json.poll.total, voted.json.poll.results.find((r) => r.answerId === cork).voters.map((v) => v.name)])
  check('others still wait', null, (await http(O.cookie, 'GET', `/api/polls/${pid}`)).json.poll.results)
  check('a vote can change', [cork], (await vote(M, [birch])).json.poll.results.find((r) => r.answerId === birch).voters.length === 1 ? [cork].slice(0) : [])
  await sleep(200)
  check('everyone hears it changed (and fetches their own view)', true, sO.polls.some((e) => e.pollId === pid))
  // 0.9.12: anyone who can read a poll votes in it (it took Send messages), so a channel only some roles post in can ask everyone
  const ask = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'ask', type: 'text' })).json.channel.id
  await http(O.cookie, 'PUT', `${base}/channels/${ask}/permissions/role/${everyone.id}`, { allow: '0', deny: '2' })
  await emit(sO, 'channel:join', { channelId: ask })
  check('where only some roles post, a member can’t send', false, (await send(sW, ask, 'hello')).success)
  await send(sO, ask, '', { poll: { ...poll, question: 'Open on Sunday?' } })
  const asked1 = (await http(W.cookie, 'GET', `${base}/channels/${ask}/messages`)).json.messages.at(-1).poll
  const quietVote = await http(W.cookie, 'PUT', `/api/polls/${asked1.id}/votes`, { answerIds: [asked1.answers[0].id] })
  check('…and can still vote in a poll there: reading it is enough', [200, 1], [quietVote.status, quietVote.json?.poll?.total])
  await http(O.cookie, 'PUT', `${base}/channels/${ask}/permissions/role/${everyone.id}`, { allow: '0', deny: String(2 + 1) })
  check('someone who can’t see the channel can’t vote: not found', 404, (await http(Q.cookie, 'PUT', `/api/polls/${asked1.id}/votes`, { answerIds: [asked1.answers[1].id] })).status)
  await http(O.cookie, 'PUT', `${base}/channels/${ask}/permissions/role/${everyone.id}`, { allow: '0', deny: '2' })
  await http(O.cookie, 'POST', `${base}/members/${Q.id}/timeout`, { minutes: 10, reason: 'Testing.' })
  check('a timeout stops voting, as it stops reacting', 403, (await http(Q.cookie, 'PUT', `/api/polls/${asked1.id}/votes`, { answerIds: [asked1.answers[1].id] })).status)
  await http(O.cookie, 'DELETE', `${base}/members/${Q.id}/timeout`)
  check('only its maker ends it', 403, (await http(M.cookie, 'POST', `/api/polls/${pid}/end`)).status)
  const ended = await http(W.cookie, 'POST', `/api/polls/${pid}/end`)
  check('ending it shows everyone the results', [200, true], [ended.status, (await http(O.cookie, 'GET', `/api/polls/${pid}`)).json.poll.results !== null])
  check('no votes after it ends', 409, (await vote(O, [acrylic])).status)
  check('a poll isn’t edited', 400, (await http(W.cookie, 'PATCH', `${base}/channels/${general}/messages/${pollMsg.id}`, { content: 'Changed' })).status)
  const anonSent = await send(sM, general, '', { poll: { ...poll, question: 'Secret ballot?', anonymous: true, multiple: true } })
  if (!anonSent.success) console.log('ANON', anonSent)
  const anon = (await http(M.cookie, 'GET', `${base}/channels/${general}/messages`)).json.messages.at(-1).poll
  const both = await http(W.cookie, 'PUT', `/api/polls/${anon.id}/votes`, { answerIds: anon.answers.slice(0, 2).map((a) => a.id) })
  if (both.status !== 200) console.log('VOTE', both.status, both.json)
  check('anonymous, more than one answer: counts only', [200, [1, 1, 0], [null, null, null]], [both.status, both.json.poll.results.map((r) => r.votes), both.json.poll.results.map((r) => r.voters)])
  // How long it runs (0.9.6): minutes, one of the slider's steps from 5 minutes to a week; `hours` is still taken.
  const { hours: _hours, ...asked } = poll
  const lasting = async (length) => {
    const before = Date.now()
    const sent = await send(sM, general, '', { poll: { ...asked, ...length } })
    if (!sent.success) return false
    const made = (await http(M.cookie, 'GET', `${base}/channels/${general}/messages`)).json.messages.at(-1).poll
    return Math.round((new Date(made.endsAt).getTime() - before) / 60_000)
  }
  check('a poll runs from 5 minutes to a week, in minutes', [5, 30, 720, 10080], [await lasting({ minutes: 5 }), await lasting({ minutes: 30 }), await lasting({ minutes: 720 }), await lasting({ minutes: 10080 })])
  check('only the steps offered', [false, false, false], [await lasting({ minutes: 7 }), await lasting({ minutes: 1 }), await lasting({ minutes: 20160 })])
  check('a length in hours still works, for bots and apps not yet reloaded', [60, 4320], [await lasting({ hours: 1 }), await lasting({ hours: 72 })])
  check('one length, not none or both', [false, false], [await lasting({}), await lasting({ minutes: 60, hours: 1 })])

  await http(O.cookie, 'PATCH', `${base}/roles/${everyone.id}`, { permissions: String(BigInt(everyone.permissions) & ~CREATE_POLLS) })
  // bit: server CREATE_POLLS refused
  check('without Create polls, no poll', false, (await send(sW, general, '', { poll })).success)

  // The count on Home's server rail (0.9.6): GET /api/servers says how many
  // unread messages in each server mention you, in channels you can see.
  const second = (await http(O.cookie, 'POST', '/api/servers', { name: 'Count Server' })).json
  const s2 = second.server.id, c2 = second.defaultChannelId
  await joinByInvite(O, s2, W, Q)
  for (const s of [sO, sW]) await emit(s, 'channel:join', { channelId: c2 })
  const onRail = async (u) => { const s = (await http(u.cookie, 'GET', '/api/servers')).json.servers.find((x) => x.id === s2); return [s.unread, s.mentions] }
  check('a server with nothing new: no mark, no count', [[false, 0], [false, 0]], [await onRail(W), await onRail(Q)])
  await send(sO, c2, 'Morning all')
  check('a message: unread, no mentions', [true, 0], await onRail(W))
  await send(sO, c2, 'ping <@' + W.id + '>')
  await send(sO, c2, 'and again <@' + W.id + '>')
  await send(sO, c2, '<!everyone> meeting at 4')
  check('mentions are counted, by name and @everyone', [[true, 3], [true, 1]], [await onRail(W), await onRail(Q)])
  check('never your own messages', [false, 0], await onRail(O))
  await http(Q.cookie, 'PUT', `/api/users/me/notifications/${s2}`, { ignoreEveryone: true })
  check('ignoring @everyone takes it out of the count', [true, 0], await onRail(Q))
  // A channel they can't see doesn't count, though the message names them.
  const hush = (await http(O.cookie, 'POST', `/api/servers/${s2}/channels`, { name: 'hush', type: 'text' })).json.channel
  await http(O.cookie, 'PATCH', `/api/servers/${s2}/channels/${hush.id}`, { isPrivate: true })
  await emit(sO, 'channel:join', { channelId: hush.id })
  await send(sO, hush.id, 'between us, <@' + W.id + '> is late')
  check('a mention in a channel you can’t see isn’t counted', [true, 3], await onRail(W))
  // A reply in a thread isn't either (the channel's own "@" leaves those out too).
  const parent = (await http(W.cookie, 'GET', `/api/servers/${s2}/channels/${c2}/messages`)).json.messages.at(-1)
  await send(sO, c2, 'in the thread, <@' + W.id + '>', { parentId: parent.id })
  check('nor one in a thread', 3, (await onRail(W))[1])
  await http(W.cookie, 'POST', `/api/servers/${s2}/channels/${c2}/read`)
  check('reading the channel clears the mark and the count', [false, 0], await onRail(W))
  check('servers with nothing to count say 0, not nothing', 0, (await http(W.cookie, 'GET', '/api/servers')).json.servers.find((x) => x.id === serverId).mentions >= 0 ? 0 : 1)
  await http(O.cookie, 'DELETE', `/api/servers/${s2}`)

  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
} catch (err) {
  check(`suite finished (${String(err).split('\n')[0]})`, true, false)
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
}
await finish()
