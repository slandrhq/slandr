// 0.9.11: forwarding a message. A copy of a message you can read, sent as a
// message of your own to up to five places you can post in (text channels,
// DMs, groups), with a line of your own. The copy carries who wrote the
// original, what it said and its files (copied, so they outlive it), and
// where it came from as ids only: the app names the channel for those who
// can see it. A forward mentions nobody; the line with it mentions as usual.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep, setRank, confirm, BASE, ORIGIN } from './helpers.mjs'

const P = 'it-fwd'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Fwd Owner'), A = await signUp(P, 'a', 'Fwd Ines'), B = await signUp(P, 'b', 'Fwd Bo'), X = await signUp(P, 'x', 'Fwd Outsider')
const sockets = []
const SEND = 2n, ATTACH = 1n << 4n
let serverId, otherId, movedId

async function upload(user, channelId, bytes, name, type) {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type }), name)
  const res = await fetch(`${BASE}/api/attachments?channelId=${channelId}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return (await res.json().catch(() => null))?.attachment ?? null
}
const fetchFile = async (user, url) => {
  const res = await fetch(`${BASE}${url}`, { headers: { cookie: user.cookie, origin: ORIGIN } })
  return { status: res.status, body: Buffer.from(await res.arrayBuffer()) }
}

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Fwd Server' })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`, general = created.defaultChannelId
  await joinByInvite(O, serverId, A, B)
  await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: false })
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles, everyone = roles.find((r) => r.position === 0)
  const channel = async (name, more = {}) => (await http(O.cookie, 'POST', `${base}/channels`, { name, ...more })).json.channel.id
  const shop = await channel('shop'), news = await channel('news'), mods = await channel('mods'), forum = await channel('help', { type: 'forum' }), voice = await channel('call', { type: 'voice' })
  await http(O.cookie, 'PATCH', `${base}/channels/${mods}`, { isPrivate: true })
  // #news: only the owner posts
  await http(O.cookie, 'PUT', `${base}/channels/${news}/permissions/role/${everyone.id}`, { allow: '0', deny: SEND.toString() })
  const os = await connect(O), as = await connect(A)
  sockets.push(os, as)
  for (const ch of [general, shop, news, mods]) await emit(os, 'channel:join', { channelId: ch })
  for (const ch of [general, shop, news]) await emit(as, 'channel:join', { channelId: ch })
  const say = async (socket, channelId, content, more = {}) => (await emit(socket, 'message:send', { nonce: crypto.randomUUID(), channelId, content, ...more })).messageId
  const history = async (who, channelId) => (await http(who.cookie, 'GET', `${base}/channels/${channelId}/messages`)).json.messages
  const forward = (who, messageId, to, note) => http(who.cookie, 'POST', `/api/messages/${messageId}/forward`, { to, ...(note !== undefined && { note }) })

  // ------------------------------------------------------------ a forward, as a message of your own
  const notice = await say(os, news, `The dust collector is serviced Thursday. <@${A.id}> and <!everyone>: no sanding from 9 to noon.`)
  const before = as.received.messages.length
  const sent = await forward(A, notice, [general], `Not till noon, see below. <@${B.id}>`)
  check('forwarded to one place', [200, 1, true], [sent.status, sent.json?.results?.length, !!sent.json?.results?.[0]?.messageId])
  const landed = (await history(B, general)).find((m) => m.id === sent.json.results[0].messageId)
  check('it’s the forwarder’s message, saying what they said with it', [A.id, `Not till noon, see below. <@${B.id}>`], [landed?.authorId, landed?.content])
  check('…carrying who wrote the original, what it said and when', ['Fwd Owner', O.id, true], [landed?.forward?.authorName, landed?.forward?.author?.id, !!landed?.forward?.sentAt])
  check('…and where it came from, as ids', [serverId, news, notice], [landed?.forward?.source?.serverId, landed?.forward?.source?.channelId, landed?.forward?.source?.messageId])
  check('what’s forwarded mentions nobody: its mentions are written out', 'The dust collector is serviced Thursday. @Fwd Ines and @everyone: no sanding from 9 to noon.', landed?.forward?.content)
  check('the line with it mentions as any message does', [B.id], landed?.mentions?.map((m) => m.id))
  await sleep(300)
  const live = as.received.messages.slice(before).find((m) => m.id === landed?.id)
  check('everyone in the channel gets it as it arrives, with what it forwards', ['Fwd Owner', news], [live?.forward?.authorName, live?.forward?.source?.channelId])

  // ------------------------------------------------------------ several places, and the ones closed to you
  const many = await forward(A, notice, [shop, news, forum, voice, shop])
  const by = Object.fromEntries((many.json?.results ?? []).map((r) => [r.channelId, r]))
  check('several places at once, each answered for itself (a place named twice is one place)', [200, 4], [many.status, many.json?.results?.length])
  check('…sent where you can post, with no line of your own', [true, ''], [!!by[shop]?.messageId, (await history(A, shop)).find((m) => m.id === by[shop]?.messageId)?.content])
  check('…not where you can’t, nor to a forum or a voice channel', ['NO_SEND', 'WRONG_KIND', 'WRONG_KIND'], [by[news]?.code, by[forum]?.code, by[voice]?.code])
  check('more than five places is refused', 400, (await forward(A, notice, [shop, general, news, forum, voice, mods])).status)
  check('no place is refused', 400, (await forward(A, notice, [])).status)
  check('a place you can’t see answers like one that isn’t there', ['Not found', 'Not found'], (await forward(A, notice, [mods, crypto.randomUUID()])).json?.results?.map((r) => r.error))

  // ------------------------------------------------------------ what you can't read can't be forwarded
  const secret = await say(os, mods, 'The alarm code changes Friday.')
  check('a message in a channel you can’t see: not found', 404, (await forward(A, secret, [general])).status)
  check('a message that isn’t there: not found', 404, (await forward(A, crypto.randomUUID(), [general])).status)
  check('someone outside the server: not found', 404, (await forward(X, notice, [general])).status)
  // Out of a private channel: the copy goes, with the channel as an id only
  const out = await forward(O, secret, [general], 'For everyone now.')
  const leaked = (await history(A, general)).find((m) => m.id === out.json?.results?.[0]?.messageId)
  const seen = (await http(A.cookie, 'GET', `${base}/channels`)).json.channels.map((c) => c.id)
  check('out of a private channel: the text arrives, and the channel is an id the reader’s list doesn’t have', ['The alarm code changes Friday.', mods, false], [leaked?.forward?.content, leaked?.forward?.source?.channelId, seen.includes(mods)])
  check('…and nothing in it names the channel', false, JSON.stringify(leaked).includes('"mods"'))

  // ------------------------------------------------------------ files go with it, as copies
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const notes = Buffer.from('Service the dust collector.\nReplace the bag.\n')
  const up = [await upload(O, general, png, 'collector.png', 'image/png'), await upload(O, general, notes, 'service notes.txt', 'text/plain')]
  const withFiles = await say(os, general, 'The quote and the notes.', { attachmentIds: up.map((u) => u.id) })
  const carried = await forward(O, withFiles, [shop], 'Filed here too.')
  const copy = (await history(A, shop)).find((m) => m.id === carried.json?.results?.[0]?.messageId)
  check('its files go with it, in order', ['collector.webp', 'service notes.txt'], copy?.attachments?.map((f) => f.filename))
  check('…as files of the new message, not the original’s', [true, true], [copy?.attachments?.every((f) => !up.some((u) => u.id === f.id)), copy?.attachments?.[1]?.bytes === notes.length])
  check('…readable by the people in the new place', [200, notes.toString()], (({ status, body }) => [status, body.toString()])(await fetchFile(A, copy.attachments[1].url)))
  await http(O.cookie, 'DELETE', `${base}/channels/${general}/messages/${withFiles}`)
  const after = (await history(A, shop)).find((m) => m.id === copy.id)
  check('the original deleted: the copy keeps its text and its files', ['The quote and the notes.', 200, 200], [after?.forward?.content, (await fetchFile(A, copy.attachments[0].url)).status, (await fetchFile(A, copy.attachments[1].url)).status])
  check('…and no longer points at a message', [general, null], [after?.forward?.source?.channelId, after?.forward?.source?.messageId])
  // Without Attach files where it's going
  await http(O.cookie, 'PUT', `${base}/channels/${shop}/permissions/role/${everyone.id}`, { allow: '0', deny: ATTACH.toString() })
  // bit: server ATTACH_FILES refused
  check('with files, to a place where you can’t attach them: refused there', 'NO_FILES', (await forward(A, copy.id, [shop])).json?.results?.[0]?.code)
  // Back to no rule of the channel's own (allow and deny both empty clears it)
  await http(O.cookie, 'PUT', `${base}/channels/${shop}/permissions/role/${everyone.id}`, { allow: '0', deny: '0' })
  // bit: server ATTACH_FILES granted
  check('…and with the rule lifted, it goes', true, !!(await forward(A, copy.id, [shop])).json?.results?.[0]?.messageId)

  // ------------------------------------------------------------ a forward of a forward carries the original
  const again = await forward(B, landed.id, [shop], 'Passing it on.')
  const second = (await history(A, shop)).find((m) => m.id === again.json?.results?.[0]?.messageId)
  check('a forward forwarded: the original’s writer and place, the new forwarder’s line', ['Fwd Owner', news, notice, 'Passing it on.', B.id], [second?.forward?.authorName, second?.forward?.source?.channelId, second?.forward?.source?.messageId, second?.content, second?.authorId])
  const filesAgain = await forward(B, copy.id, [general])
  check('…with its files, copied again', 2, (await history(A, general)).find((m) => m.id === filesAgain.json?.results?.[0]?.messageId)?.attachments?.length)

  // ------------------------------------------------------------ direct messages and groups, another server
  const dm = (await http(O.cookie, 'POST', '/api/dms', { userId: A.id })).json.channelId
  const group = (await http(O.cookie, 'POST', '/api/dms/groups', { userIds: [A.id, B.id] })).json.channelId
  const toPeople = await forward(O, notice, [dm, group], 'Heads up.')
  check('to a direct message and a group', [true, true], toPeople.json?.results?.map((r) => !!r.messageId))
  const inDm = (await http(A.cookie, 'GET', `/api/dms/${dm}/messages`)).json.messages.find((m) => m.id === toPeople.json.results[0].messageId)
  check('the DM’s history carries it', ['Heads up.', 'Fwd Owner', news], [inDm?.content, inDm?.forward?.authorName, inDm?.forward?.source?.channelId])
  const started = (await http(A.cookie, 'GET', `/api/dms/${group}/messages`)).json.messages.find((m) => m.event)
  check('a group’s event line isn’t a message to forward', 400, (await forward(A, started.id, [general])).status)
  check('out of a DM, by one of its people', true, !!(await forward(A, inDm.id, [general])).json?.results?.[0]?.messageId)
  check('…not by someone who isn’t in it', 404, (await forward(B, inDm.id, [general])).status)
  otherId = (await http(A.cookie, 'POST', '/api/servers', { name: 'Fwd Other' })).json
  const across = await forward(A, notice, [otherId.defaultChannelId], 'From the workshop.')
  otherId = otherId.server.id
  const elsewhere = (await http(A.cookie, 'GET', `/api/servers/${otherId}/channels/${across.json.results[0].channelId}/messages`)).json.messages.at(-1)
  check('to another server you’re in: the source says which server it was', [serverId, news], [elsewhere?.forward?.source?.serverId, elsewhere?.forward?.source?.channelId])

  // ------------------------------------------------------------ encrypted conversations are the device's business
  await query(`update channels set encryption = 'on' where id = $1`, [dm])
  check('into an encrypted conversation: the server won’t, the device does', 'ENCRYPTED_PLACE', (await forward(O, notice, [dm])).json?.results?.[0]?.code)
  await query(`update channels set encryption = 'off' where id = $1`, [dm])
  await query(`update messages set e2ee_epoch = 1 where id = $1`, [inDm.id])
  check('an encrypted message: the server can’t read it to forward it', [400, 'ENCRYPTED_SOURCE'], (({ status, json }) => [status, json?.code])(await forward(A, inDm.id, [general])))
  await query(`update messages set e2ee_epoch = null where id = $1`, [inDm.id])

  // ------------------------------------------------------------ the rules of the place it goes to
  await http(O.cookie, 'POST', `${base}/members/${B.id}/timeout`, { minutes: 10, reason: 'Testing.' })
  const timedOut = await forward(B, notice, [general])
  check('timed out: no forwarding into the server', [true, false], [!!timedOut.json?.results?.[0]?.code, !!timedOut.json?.results?.[0]?.messageId])
  await http(O.cookie, 'DELETE', `${base}/members/${B.id}/timeout`)

  // ------------------------------------------------------------ the server archive carries what was forwarded
  const settled = async (who, url, key) => { for (let i = 0; i < 100; i++) { const job = (await http(who.cookie, 'GET', url)).json[key]; if (!job || job.status !== 'working') return job; await sleep(300) } }
  await http(O.cookie, 'POST', `${base}/export`, { includeFiles: false })
  await settled(O, `${base}/export`, 'export')
  const archive = new Uint8Array(await (await fetch(`${BASE}${base}/export/download`, { headers: { cookie: O.cookie, origin: ORIGIN } })).arrayBuffer())
  await setRank(X.id, 'admin')
  const form = new FormData()
  form.append('file', new Blob([archive], { type: 'application/zip' }), 'archive.zip')
  const taken = await (await fetch(`${BASE}/api/server-imports`, { method: 'POST', body: form, headers: { cookie: X.cookie, origin: ORIGIN } })).json()
  await http(X.cookie, 'POST', `/api/server-imports/${taken.import?.id}/start`, { confirm: true })
  const job = await settled(X, '/api/server-imports', 'import')
  movedId = job?.serverId
  // (a new server's first channel is #chat: `general` above is its id)
  const movedGeneral = movedId ? (await http(X.cookie, 'GET', `/api/servers/${movedId}/channels`)).json.channels.find((c) => c.name === 'chat') : null
  const movedCopy = movedGeneral ? (await http(X.cookie, 'GET', `/api/servers/${movedId}/channels/${movedGeneral.id}/messages`)).json.messages.find((m) => m.content.startsWith('Not till noon')) : null
  check('an exported server, imported again: a forward keeps who wrote what it forwards, and what it said', ['ready', 'Fwd Owner', true, null],
    [job?.status, movedCopy?.forward?.authorName, movedCopy?.forward?.content?.startsWith('The dust collector'), movedCopy?.forward?.source ?? null])

  // ------------------------------------------------------------ pins, search, and when things go away
  await http(O.cookie, 'PUT', `${base}/channels/${general}/messages/${landed.id}/pin`, { pinned: true })
  const pin = (await http(A.cookie, 'GET', `${base}/channels/${general}/pins`)).json.pins.find((m) => m.id === landed.id)
  check('a pinned forward shows what it forwards', 'Fwd Owner', pin?.forward?.authorName)
  const found = (await http(A.cookie, 'GET', `${base}/search?q=${encodeURIComponent('Not till noon')}`)).json?.results?.find((m) => m.id === landed.id)
  check('search finds it by the line with it, and carries the forward', 'Fwd Owner', found?.forward?.authorName)
  await http(O.cookie, 'DELETE', `${base}/channels/${news}`)
  const orphan = (await history(A, general)).find((m) => m.id === landed.id)
  check('its channel deleted: the copy stays, with nowhere to go back to', ['Fwd Owner', null, true], [orphan?.forward?.authorName, orphan?.forward?.source, orphan?.forward?.content?.startsWith('The dust collector')])
  await http(A.cookie, 'DELETE', `${base}/channels/${general}/messages/${landed.id}`)
  check('a forward deleted takes its copy with it', 0, (await query(`select count(*)::int as n from message_forwards where message_id = $1`, [landed.id]))[0].n)

  // A bot's and a demo account's forwards keep no name once the account is deleted (0.10.0, F7, W11-10), as a person's
  // don't (data-export.test.mjs): a trigger on the account's row, whichever way it's deleted
  await setRank(O.id, 'admin')
  await confirm(O)
  const fwdBot = (await http(O.cookie, 'POST', '/api/bots', { name: 'Fwd Helper Bot' })).json?.bot
  const fwdDemo = (await http(O.cookie, 'POST', '/api/instance/demo-accounts', { name: 'Fwd Demo Mara' })).json?.user
  const nameOn = async (messageId) => (await query(`select author_name from message_forwards where message_id = $1`, [messageId]))[0]?.author_name
  const forwardOf = async (authorId, words) => {
    const [said] = await query(`insert into messages (channel_id, author_id, content) values ($1, $2, $3) returning id`, [general, authorId, words])
    return (await http(A.cookie, 'POST', `/api/messages/${said.id}/forward`, { to: [general] })).json?.results?.[0]?.messageId
  }
  const botFwd = await forwardOf(fwdBot?.id, 'A bot says the build is green')
  const demoFwd = await forwardOf(fwdDemo?.id, 'A demo account says hello')
  check('a bot’s and a demo account’s messages forwarded keep their names while they’re here', ['Fwd Helper Bot', 'Fwd Demo Mara'], [await nameOn(botFwd), await nameOn(demoFwd)])
  const botGone = await http(O.cookie, 'DELETE', `/api/bots/${fwdBot?.id}`)
  const demoGone = await http(O.cookie, 'DELETE', `/api/instance/demo-accounts/${fwdDemo?.id}`)
  check('…the bot deleted, and the demo account: their forwards keep no name (shown as Deleted User)', [true, true, '', ''],
    [botGone.status < 300, demoGone.status < 300, await nameOn(botFwd), await nameOn(demoFwd)])
  const shown = (await history(A, general)).filter((m) => [botFwd, demoFwd].includes(m.id)).map((m) => m.forward?.authorName)
  check('…and the app is given no name for them', ['', ''], shown)
} catch (err) {
  check('the suite ran to the end', 'no error', String(err?.stack ?? err).slice(0, 500))
} finally {
  for (const s of sockets) s.close()
  if (otherId && typeof otherId === 'string') await http(A.cookie, 'DELETE', `/api/servers/${otherId}`, { confirm: 'Fwd Other' }).catch(() => {})
  if (movedId) await http(X.cookie, 'DELETE', `/api/servers/${movedId}`).catch(() => {})
  // The server goes before its owner: an account that still owns one isn't deleted
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`).catch(() => {})
  for (const u of [O, A, B, X]) await deleteAccount(u)
  await finish()
}
