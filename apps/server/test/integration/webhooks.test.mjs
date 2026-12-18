// 0.8.0: incoming webhooks. A URL per text channel (Channel settings →
// Webhooks, Manage channels) that any program can POST to; it posts as its
// own named author with a Bot tag.
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, connect, emit, joinByInvite, sleep, BASE, ORIGIN } from './helpers.mjs'

const P = 'it-hooks'
await cleanupLeftovers(P)
const users = []
const sockets = []

/** What a program does: POST JSON to the URL, nothing else. */
async function post(url, body, headers = {}) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
  const text = await res.text()
  let json
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  return { status: res.status, json }
}

try {
  const A = await signUp(P, 'a', 'Ava Owner')
  const C = await signUp(P, 'c', 'Cy Member', { host: false })
  users.push(A, C)
  const created = (await http(A.cookie, 'POST', '/api/servers', { name: 'Hook Land' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  await joinByInvite(A, serverId, C)
  const base = `/api/servers/${serverId}/channels/${general}/webhooks`

  // ------------------------------------------------------------ making one
  check('listing takes Manage channels', 403, (await http(C.cookie, 'GET', base)).status)
  check('none yet, ten allowed', [[], 10], await http(A.cookie, 'GET', base).then((r) => [r.json.webhooks, r.json.limit]))
  const made = await http(A.cookie, 'POST', base, { name: 'Build Bot' })
  check('a webhook is made with its URL', [201, true], [made.status, made.json?.webhook?.url?.startsWith(`${ORIGIN}/api/webhooks/`)])
  const hook = made.json.webhook
  const url = hook.url.replace(ORIGIN, BASE)
  check('its author is a bot of the webhook kind, nobody\'s, in no server', [true, true, null, 0],
    await query(`select u.is_bot, u.is_webhook, u.bot_owner_id, (select count(*)::int from server_members m where m.user_id = u.id) as n from "user" u where u.id = $1`, [hook.userId]).then(([r]) => [r.is_bot, r.is_webhook, r.bot_owner_id, r.n]))
  check('the list shows it without the URL, with who made it', [1, 'Build Bot', 'Ava Owner', undefined, 0],
    await http(A.cookie, 'GET', base).then((r) => [r.json.webhooks.length, r.json.webhooks[0].name, r.json.webhooks[0].createdBy, r.json.webhooks[0].url, r.json.webhooks[0].messageCount]))
  check('a name is needed', 400, (await http(A.cookie, 'POST', base, { name: '  ' })).status)
  check('only in text channels', 404, (await (async () => {
    const voice = (await http(A.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'Voice', type: 'voice' })).json
    const id = voice.channel?.id ?? voice.id
    return http(A.cookie, 'POST', `/api/servers/${serverId}/channels/${id}/webhooks`, { name: 'Nope' })
  })()).status)
  check('the author isn\'t a bot people can find or add', [[], 404], [
    (await http(A.cookie, 'GET', '/api/bots/search?q=build')).json.bots,
    (await http(A.cookie, 'POST', `/api/servers/${serverId}/bots`, { botId: hook.userId })).status,
  ])
  await query(`update "user" set role = 'creator' where id = $1`, [A.id])
  check('…nor on the Users page', false, (await http(A.cookie, 'GET', '/api/instance/users')).json.users?.some((u) => u.id === hook.userId))
  await query(`update "user" set role = 'member' where id = $1`, [A.id])

  // ------------------------------------------------------------ posting through it
  const cs = await connect(C)
  sockets.push(cs)
  await emit(cs, 'channel:join', { channelId: general })
  const posted = await post(url, { content: 'Build **passed** on main' })
  check('a program posts with no sign-in', [201, true], [posted.status, !!posted.json?.id])
  await sleep(300)
  const heard = cs.received.messages.find((m) => m.id === posted.json.id)
  check('members hear it, from the webhook, tagged as a bot', ['Build Bot', true, 'Build **passed** on main'], [heard?.author.name, heard?.author.bot, heard?.content])
  check('`text` works too, for tools that speak Slack', 201, (await post(url, { text: 'Hello from text' })).status)
  check('nothing to say', 400, (await post(url, { content: '   ' })).status)
  check('@everyone is written out: a webhook can\'t ping everyone', true, await post(url, { content: 'Hi <!everyone>' }).then(async (r) => {
    await sleep(200)
    return cs.received.messages.find((m) => m.id === r.json.id)?.content === 'Hi @everyone'
  }))
  check('it reads back in history, as a bot', true, (await http(C.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages?limit=10`)).json.messages.some((m) => m.id === posted.json.id && m.author.bot))
  check('the webhook counts its messages and notes the time', [4, true], await http(A.cookie, 'GET', base).then((r) => [r.json.webhooks[0].messageCount, !!r.json.webhooks[0].lastUsedAt]))
  check('a wrong token', 404, (await post(url.replace(/[^/]+$/, 'slandr_' + 'x'.repeat(40)), { content: 'nope' })).status)
  check('a wrong id', 404, (await post(url.replace(hook.id, '00000000-0000-4000-8000-000000000000'), { content: 'nope' })).status)
  check('the token isn\'t a bot token', 401, (await fetch(`${BASE}/api/servers`, { headers: { Origin: ORIGIN, Authorization: `Bearer ${url.split('/').pop()}` } })).status)

  // ------------------------------------------------------------ rename, picture, reset
  check('renamed', 'Deploy Bot', (await http(A.cookie, 'PATCH', `${base}/${hook.id}`, { name: 'Deploy Bot' })).json?.webhook?.name)
  await sleep(200)
  check('…and the next post carries the new name', 'Deploy Bot', await post(url, { content: 'again' }).then(async (r) => { await sleep(200); return cs.received.messages.find((m) => m.id === r.json.id)?.author.name }))
  const reset = await http(A.cookie, 'POST', `${base}/${hook.id}/reset`)
  check('a reset gives a new URL', [200, true], [reset.status, reset.json?.webhook?.url !== hook.url])
  check('the old URL is dead', 404, (await post(url, { content: 'old' })).status)
  const url2 = reset.json.webhook.url.replace(ORIGIN, BASE)
  check('the new one works', 201, (await post(url2, { content: 'new' })).status)
  check('someone else\'s channel', 404, (await http(A.cookie, 'PATCH', `/api/servers/${serverId}/channels/00000000-0000-4000-8000-000000000000/webhooks/${hook.id}`, { name: 'x' })).status)

  // ------------------------------------------------------------ what was sent to Discord (0.9.10)
  const dc = await post(url2, { username: 'Deploy Bot', content: 'Deployed **1.4.2**', embeds: [{ title: 'Release notes', url: 'https://example.org/notes', description: 'Three fixes.', fields: [{ name: 'Took', value: '4 min' }], footer: { text: 'ci.example.org' } }], avatar_url: 'https://example.org/a.png', tts: false, allowed_mentions: { parse: [] } })
  check('Discord’s shape posts: the username first, then the content, then each embed as text and links', [201, 'A **Deploy Bot**\n\nDeployed **1.4.2**\n\n**[Release notes](https://example.org/notes)**\nThree fixes.\n**Took:** 4 min\nci.example.org'.slice(2)],
    [dc.status, (await http(C.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages?limit=20`)).json.messages.find((m) => m.id === dc.json.id)?.content])
  check('embeds alone are enough', 201, (await post(url2, { embeds: [{ description: 'Only this.' }] })).status)
  check('…but an embed with nothing to say isn’t', 400, (await post(url2, { embeds: [{ color: 123 }] })).status)
  const pic = await post(url2, { embeds: [{ image: { url: 'https://example.org/p.png' } }] })
  check('a picture in an embed is its link', [201, 'https://example.org/p.png'], [pic.status, (await http(C.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages?limit=20`)).json.messages.find((m) => m.id === pic.json.id)?.content])
  check('a bad embed link is refused', 400, (await post(url2, { embeds: [{ title: 'x', url: 'not a link' }] })).status)
  check('eleven embeds are too many', 400, (await post(url2, { embeds: Array.from({ length: 11 }, () => ({ description: 'x' })) })).status)

  // ------------------------------------------------------------ the limit per channel
  for (let i = 0; i < 9; i++) await http(A.cookie, 'POST', base, { name: `Hook ${i}` })
  check('ten per channel', 409, (await http(A.cookie, 'POST', base, { name: 'Eleventh' })).status)

  // ------------------------------------------------------------ gone
  const authorId = hook.userId
  check('deleted', 204, (await http(A.cookie, 'DELETE', `${base}/${hook.id}`)).status)
  check('…with its author user; its messages stay from a deleted account', [0, null], [
    (await query(`select count(*)::int as n from "user" where id = $1`, [authorId]))[0].n,
    (await http(C.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages?limit=20`)).json.messages.find((m) => m.id === posted.json.id)?.author,
  ])
  check('the URL is dead', 404, (await post(url2, { content: 'gone' })).status)
  check('the audit log has it', ['webhook.create', 'webhook.reset', 'webhook.delete'],
    await query(`select action from audit_log where server_id = $1 and action like 'webhook.%' and details->>'name' in ('Build Bot', 'Deploy Bot') order by created_at`, [serverId]).then((rows) => rows.map((r) => r.action)))
  const authors = await query(`select user_id from webhooks where server_id = $1`, [serverId])
  await http(A.cookie, 'DELETE', `/api/servers/${serverId}`)
  check('deleting the server deletes its webhooks\' authors', 0, (await query(`select count(*)::int as n from "user" where id = any($1::text[])`, [authors.map((a) => a.user_id)]))[0].n)
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
  await finish()
}
