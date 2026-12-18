// Delete account → Also delete everything I posted (0.9.21, lib/erasure.ts, board 21.3): the same checks as deleting
// (no servers owned, the password, a hold on the account); the account signed out and refused sign-in at once; a job
// in the erasure lane deletes what it posted everywhere (a server's channel, a forum post with its title, a DM, a
// file), telling open pages a channel at a time, writes each server's removal in its audit log as the account's own,
// then deletes the account; its reactions go with it; the email when it's finished. A legal hold (the test plugin's)
// keeps the messages it holds, and the email says so. Progress read by the request's ticket, with no session.
// Needs the test plugin (SLANDR_PLUGINS, as CI starts the API) for the hold; mail goes to Mailpit.
import crypto from 'node:crypto'
import {
  BASE, ORIGIN, PASSWORD, check, cleanupLeftovers, connect, deleteAccount, emailOn, emit, finish, http, joinByInvite, query, restoreEmail, signIn, signUp, sleep, takeOverEmail, waitForMail,
} from './helpers.mjs'

const P = 'it-erase'
await cleanupLeftovers(P)
const users = []
const make = async (tag, name) => { const u = await signUp(P, tag, name); users.push(u); return u }
const sockets = []
let serverId, saved, plugin = true

// A small PNG, uploaded as the browser does
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
async function upload(user, channelId) {
  const form = new FormData()
  form.append('file', new Blob([PNG], { type: 'image/png' }), 'dot.png')
  const res = await fetch(`${BASE}/api/attachments?channelId=${channelId}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return (await res.json().catch(() => null))?.attachment
}
const send = async (socket, channelId, body) => {
  await emit(socket, 'channel:join', { channelId })
  return emit(socket, 'message:send', { channelId, nonce: crypto.randomUUID(), ...body })
}
// The erasure job of an account, waited for to its end (its row, not the ticket: the ticket says done a moment before the
// job's result is written)
async function jobOf(userId, ms = 90_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const [job] = await query(`select status, requested_by, result from instance_jobs where lane = 'erasure' and payload->>'userId' = $1 order by created_at desc limit 1`, [userId])
    if (job && !['queued', 'running'].includes(job.status)) return job
    await sleep(300)
  }
  return null
}

try {
  saved = await takeOverEmail()
  await emailOn('Slandr <slandr@test.local>')
  const O = await make('owner', 'Ora Owner'), W = await make('wes', 'Wes Erases'), B = await make('bea', 'Bea Stays'), H = await make('hal', 'Hal Held')
  const made = (await http(O.cookie, 'POST', '/api/servers', { name: `Erase Hall ${Date.now() % 100000}` })).json
  serverId = made.server.id
  const general = made.defaultChannelId
  const forum = (await http(O.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'help', type: 'forum' })).json.channel.id
  const vault = (await http(O.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'vault' })).json.channel.id
  await joinByInvite(O, serverId, W, B, H)
  const ws = await connect(W), bs = await connect(B), hs = await connect(H)
  sockets.push(ws, bs, hs)

  // What Wes posts: two messages, one with a file, a forum post; a DM to Bea; a reaction on Bea's message
  const one = await send(ws, general, { content: 'first from Wes' })
  const file = await upload(W, general)
  const two = await send(ws, general, { content: 'with a picture', attachmentIds: [file?.id].filter(Boolean) })
  const post = await send(ws, forum, { title: 'Wes asks a question', content: 'How do I…?' })
  const dm = (await http(W.cookie, 'POST', '/api/dms', { userId: B.id })).json
  const dmId = dm.channelId ?? dm.dm?.channelId ?? dm.channel?.id
  const inDm = await send(ws, dmId, { content: 'a DM from Wes' })
  const bea = await send(bs, general, { content: 'Bea stays' })
  // …a poll (round 2: its question and answers go with it), and Bea forwards his picture message (her copy of his words
  // and file go; her own line stays)
  const poll = await send(ws, general, { content: '', poll: { question: 'WES-POLL question?', answers: [{ text: 'WES-ANSWER one' }, { text: 'WES-ANSWER two' }], hours: 24 } })
  const fwd = await http(B.cookie, 'POST', `/api/messages/${two.messageId}/forward`, { to: [general], note: 'Bea’s own line' })
  const fwdId = fwd.json?.results?.[0]?.messageId
  check('Wes posted; Bea forwarded one with its file', [true, true, true, true, true, true, true, 1], [!!one.messageId, !!two.messageId, !!post.messageId, !!inDm.messageId, !!file, !!poll.messageId, !!fwdId,
    (await query(`select count(*)::int as n from attachments where message_id = $1`, [fwdId]))[0]?.n])
  await http(W.cookie, 'PUT', `/api/messages/${bea.messageId}/reactions/${encodeURIComponent('👍')}`)

  // The checks before anything happens
  check('an owner is refused, naming the servers', [409, true], await http(O.cookie, 'POST', '/api/users/me/erase', { password: PASSWORD }).then((r) => [r.status, Array.isArray(r.json?.ownedServers)]))
  check('a wrong password is refused', 403, (await http(W.cookie, 'POST', '/api/users/me/erase', { password: 'not-it-at-all' })).status)
  const counts = (await http(W.cookie, 'GET', '/api/users/me/erasure')).json.counts
  check('what would go, counted for the dialog', { messages: 5, servers: 1, conversations: 1, files: 1, posts: 1 }, counts)

  // Asked: signed out at once, sign-in refused with its own words
  const heard = []
  bs.on('messages:deleted', (e) => heard.push(e))
  await emit(bs, 'channel:join', { channelId: general })
  // Two tabs asking at once: one request, one ticket
  const [asked, twin] = await Promise.all([http(W.cookie, 'POST', '/api/users/me/erase', { password: PASSWORD }), http(W.cookie, 'POST', '/api/users/me/erase', { password: PASSWORD })])
  check('asked: 202 with a ticket, the counts, and that email works', [202, true, 5, true], [asked.status, typeof asked.json?.ticket === 'string', asked.json?.counts?.messages, asked.json?.email])
  check('…asked twice at once, it’s the same request (or the second is refused, signed out)', true, twin.status === 401 || twin.json?.ticket === asked.json.ticket)
  check('…signed out at once', 401, (await http(W.cookie, 'GET', '/api/users/me')).status)

  const job = await jobOf(W.id)
  const status = (await http(null, 'GET', `/api/users/erasure/${asked.json.ticket}`)).json
  check('the job finishes; its ticket says so', ['done', 'done', 5, 0], [job?.status, status?.state, status?.done, status?.held])
  const rows = await query(`select id, deleted_at is not null as gone, content, author_id from messages where id = any($1::uuid[]) order by id`, [[one.messageId, two.messageId, post.messageId, inDm.messageId, poll.messageId]])
  check('everything Wes posted is deleted: the server’s, the forum’s, the DM, the poll', [5, true], [rows.length, rows.every((r) => r.gone && r.content === '')])
  check('…the poll’s question and answers too, and none is served', [0, false], [(await query(`select count(*)::int as n from polls where message_id = $1`, [poll.messageId]))[0].n,
    JSON.stringify((await http(B.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).json).includes('WES-POLL')])
  const [copy] = await query(`select f.content, f.author_name, m.content as line, (select count(*)::int from attachments a where a.message_id = f.message_id) as files from message_forwards f join messages m on m.id = f.message_id where f.message_id = $1`, [fwdId])
  check('…Bea’s forward of his: his words, name and the copied file gone; her own line stays', ['', '', 0, 'Bea’s own line'], [copy?.content, copy?.author_name, copy?.files, copy?.line])
  check('…the forum post’s title too', '', (await query(`select title from forum_posts where message_id = $1`, [post.messageId]))[0]?.title)
  check('…the file', 0, (await query(`select count(*)::int as n from attachments where id = $1`, [file.id]))[0].n)
  check('then the account: gone, its reaction with it', [0, 0], [
    (await query(`select count(*)::int as n from "user" where id = $1`, [W.id]))[0].n,
    (await query(`select count(*)::int as n from message_reactions where user_id = $1`, [W.id]))[0].n])
  users.splice(users.indexOf(W), 1)
  check('Bea’s message stays', false, (await query(`select deleted_at is not null as gone from messages where id = $1`, [bea.messageId]))[0].gone)
  check('Bea’s open page heard general’s in one event', true, heard.some((e) => e.channelId === general && [one.messageId, two.messageId].every((id) => e.messages.some((m) => m.id === id))))
  const [entry] = await query(`select details from audit_log where server_id = $1 and action = 'member.messages-deleted'`, [serverId])
  check('the server’s audit log: the removal as the account’s own', ['Wes Erases', 4, true], [entry?.details.actorName, entry?.details.count, entry?.details.erased])
  check('its job: done, asked by nobody named, what went', ['done', null, 5, 1, 1, 1], [job?.status, job?.requested_by, job?.result.messages, job?.result.files, job?.result.posts, job?.result.forwards])
  const mail = await waitForMail(W.email, 1, 8000)
  check('the email when it’s finished: what went, what stayed', [1, true, true], [mail.length, /is deleted$/.test(mail[0]?.subject ?? ''), /5 messages, 1 files, 1 forum and gallery posts/.test(mail[0]?.text ?? '')])

  // Signing in while it runs (round 2: a job held running by its size, so the account is still there): refused in the
  // board's words, never a 500
  const S = await make('sid', 'Sid Slow')
  await joinByInvite(O, serverId, S)
  await query(`insert into messages (channel_id, author_id, content) select $1, $2, 'slow ' || g from generate_series(1, 20000) g`, [general, S.id])
  const sAsked = await http(S.cookie, 'POST', '/api/users/me/erase', { password: PASSWORD })
  const again = await http(null, 'POST', '/api/auth/sign-in/email', { email: S.email, password: PASSWORD })
  check('signing in meanwhile is refused, saying why', [202, 403, 'This account is being deleted, with everything it posted. It can’t be signed in to; an email comes when it’s finished.'], [sAsked.status, again.status, again.json?.message])
  check('…its job ends with all 20,000', ['done', 20000], await jobOf(S.id).then((j) => [j?.status, j?.result?.messages]))
  users.splice(users.indexOf(S), 1)

  // A legal hold on one channel (the test plugin's guard): Hal's message there stays, the rest goes, and the email says so
  const h1 = await send(hs, general, { content: 'Hal in general' })
  const h2 = await send(hs, vault, { content: 'Hal in the vault' })
  const hold = await http(O.cookie, 'POST', '/api/plugins/test-plugin/hold', { channelId: vault })
  if (hold.status !== 200) { plugin = false; console.log('  SKIP  the hold (the test plugin isn’t loaded)') }
  else {
    const hAsked = await http(H.cookie, 'POST', '/api/users/me/erase', { password: PASSWORD })
    await jobOf(H.id)
    const hDone = (await http(null, 'GET', `/api/users/erasure/${hAsked.json.ticket}`)).json
    check('a hold on one channel: the rest goes, that one stays, and the ticket counts it', ['done', 1, 1], [hDone?.state, hDone?.done, hDone?.held])
    check('…recorded as the erased account’s, with its name', [[h2.messageId, 'Hal Held']], (await query(`select message_id, name from erasure_held where account_id = $1`, [H.id])).map((r) => [r.message_id, r.name]))
    check('…the vault’s message is still there, the general one gone', [false, true], await query(`select id, deleted_at is not null as gone from messages where id = any($1::uuid[])`, [[h1.messageId, h2.messageId]])
      .then((r) => [r.find((x) => x.id === h2.messageId)?.gone, r.find((x) => x.id === h1.messageId)?.gone]))
    users.splice(users.indexOf(H), 1)
    const hMail = await waitForMail(H.email, 1, 8000)
    check('…and the email says what’s held, and that it goes when the hold ends', true, /Some of it is held\. 1 messages in Erase Hall.*deleted when the hold ends/s.test(hMail[0]?.text ?? ''))
    // The hold lifted: at the sweep's next ask it's deleted, the record gone, the server's audit log says so
    await http(O.cookie, 'DELETE', `/api/plugins/test-plugin/hold/${vault}`)
    // (waited for until the sweep's last step, its audit entry, so nothing is read halfway through it)
    const audited = async () => (await query(`select count(*)::int as n from audit_log where server_id = $1 and action = 'member.messages-deleted' and actor_id is null and details->>'afterHold' = 'true' and details->>'name' = 'Hal Held'`, [serverId]))[0].n
    // (asked again a minute after it was held, then 2, 4… minutes after each refusal: a few minutes at most here)
    for (let i = 0; i < 300 && !(await audited()); i++) await sleep(1000)
    check('hold lifted: the vault’s message deleted, its record gone, in the audit log by nobody', [true, 0, 1], [
      (await query(`select deleted_at is not null as gone from messages where id = $1`, [h2.messageId]))[0]?.gone,
      (await query(`select count(*)::int as n from erasure_held where message_id = $1`, [h2.messageId]))[0].n, await audited()])
  }
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  const owner = users.find((u) => u.name === 'Ora Owner')
  if (owner && serverId) await http((await signIn(owner.email)).cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of users) {
    const s = await signIn(u.email)
    if (s.status === 200) await deleteAccount({ ...u, cookie: s.cookie })
  }
  if (saved) await restoreEmail(saved)
  void plugin
}
await finish()
