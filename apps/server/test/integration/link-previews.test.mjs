// Link previews (3.21), without the internet: a preview already cached is
// served as the site's (so nothing here depends on YouTube being up); only
// the trusted sites; the instance switch; thumbnails by name only; and the
// sender taking a message's previews away. Since 0.10.0 (S26) a preview is
// asked with the message that carries the link, and only a message the
// asker reads gets one: the same 404 for every other.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep, setRank } from './helpers.mjs'

const P = 'it-previews'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Preview Owner'), A = await signUp(P, 'a', 'Preview Alice'), C = await signUp(P, 'c', 'Preview Carl')
const sockets = []
let serverId, general
// A message carrying the link, written as it's sent (straight to the database, so the checks don't wait on the socket)
const post = async (user, content, channelId = general) => (await query(`insert into messages (channel_id, author_id, content) values ($1, $2, $3) returning id`, [channelId, user.id, content]))[0].id
const askFor = (user, url, messageId) => http(user.cookie, 'GET', `/api/link-previews?url=${encodeURIComponent(url)}${messageId ? `&messageId=${messageId}` : ''}`)
const ask = async (user, url, channelId = general) => askFor(user, url, await post(user, `Look: ${url}`, channelId))
// A made-up video, cached as if fetched a moment ago.
const VIDEO = 'https://www.youtube.com/watch?v=Zz9_Zz9-Zz9'

try {
  await query(`delete from link_previews where url = $1`, [VIDEO])
  await query(`insert into link_previews (url, ok, data, fetched_at) values ($1, true, $2, now())`, [VIDEO,
    JSON.stringify({ title: 'Framing a window', description: null, author: 'Build Right', thumbnail: null, duration: 872, state: null, detail: null })])
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Preview Server' })).json
  serverId = created.server.id
  general = created.defaultChannelId
  await joinByInvite(O, serverId, A, C)

  // ------------------------------------------------------------ the route
  const got = await ask(A, 'https://youtu.be/Zz9_Zz9-Zz9?si=tracking')
  check('a link to a trusted site: its preview, from the cache', [200, 'YouTube', 'Framing a window', 'Build Right'], [got.status, got.json?.preview?.site, got.json?.preview?.title, got.json?.preview?.author])
  check('…with a player that loads from youtube-nocookie.com', 'https://www.youtube-nocookie.com/embed/Zz9_Zz9-Zz9?autoplay=1&rel=0', got.json?.preview?.player)
  check('…under one address however it was written', VIDEO, got.json?.preview?.url)
  check('other sites: none', [404, 404, 404], [(await ask(A, 'https://example.com/a')).status, (await ask(A, 'https://youtube.com.evil.example/watch?v=Zz9_Zz9-Zz9')).status, (await ask(A, 'http://127.0.0.1:3000/api/instance')).status])
  check('signed out: none', 401, (await http(null, 'GET', `/api/link-previews?url=${encodeURIComponent(VIDEO)}`)).status)

  // ------------------------------------------------------------ only a link in a message you read (0.10.0, S26)
  const NONE = [404, 'NO_PREVIEW']
  const said = (r) => [r.status, r.json?.code]
  check('no message: none, even for a kept preview', NONE, said(await askFor(A, VIDEO)))
  check('a message that isn’t there, or isn’t an id: none', [NONE, NONE], [said(await askFor(A, VIDEO, crypto.randomUUID())), said(await askFor(A, VIDEO, 'not-an-id'))])
  const staff = (await http(O.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'staff-only', type: 'text', isPrivate: true })).json?.channel?.id
  const hidden = await post(O, `For staff: ${VIDEO}`, staff)
  check('a message in a private channel someone else can’t see: none (its owner gets it)', [NONE, 200], [said(await askFor(A, VIDEO, hidden)), (await askFor(O, VIDEO, hidden)).status])
  const other = await post(A, 'Nothing to see here')
  check('a message that doesn’t carry the link: none', NONE, said(await askFor(A, VIDEO, other)))
  const fourth = await post(A, 'https://youtu.be/aaaaaaaaaaa https://youtu.be/bbbbbbbbbbb https://youtu.be/ccccccccccc ' + VIDEO)
  check('…nor one carrying it past its first three previewed links', NONE, said(await askFor(A, VIDEO, fourth)))
  const gone = await post(A, `Gone: ${VIDEO}`)
  await query(`update messages set deleted_at = now() where id = $1`, [gone])
  check('a deleted message: none', NONE, said(await askFor(A, VIDEO, gone)))
  const away = await post(A, `Taken away: ${VIDEO}`)
  await query(`update messages set previews_hidden = true where id = $1`, [away])
  check('a message whose previews were taken away: none', NONE, said(await askFor(A, VIDEO, away)))
  const sealed = await post(A, VIDEO)
  await query(`update messages set e2ee_epoch = 1 where id = $1`, [sealed])
  check('an encrypted message: none', NONE, said(await askFor(A, VIDEO, sealed)))
  // A conversation: its two people, nobody else
  const dm = (await http(A.cookie, 'POST', '/api/dms', { userId: O.id })).json
  const dmId = dm?.channel?.id ?? dm?.channelId ?? dm?.id
  const inDm = dmId ? await post(A, `Between us: ${VIDEO}`, dmId) : null
  check('a conversation’s link: a preview for its two people, none for a third', [200, 200, NONE], inDm ? [(await askFor(A, VIDEO, inDm)).status, (await askFor(O, VIDEO, inDm)).status, said(await askFor(C, VIDEO, inDm))] : ['no conversation', JSON.stringify(dm)])
  check('a thumbnail only by its name', [404, 404], [(await http(A.cookie, 'GET', '/api/link-previews/..%2F..%2Fattachments%2Fx')).status, (await http(A.cookie, 'GET', `/api/link-previews/${'a'.repeat(40)}.webp`)).status])

  // ------------------------------------------------------------ the instance switch
  await setRank(O.id, 'admin')
  await http(O.cookie, 'PATCH', '/api/instance', { linkPreviews: false })
  check('turned off for the instance: none', 404, (await ask(A, VIDEO)).status)
  await http(O.cookie, 'PATCH', '/api/instance', { linkPreviews: true })
  await setRank(O.id, 'host')
  check('…and back', 200, (await ask(A, VIDEO)).status)

  // ------------------------------------------------------------ taking previews away
  const os = await connect(O); sockets.push(os)
  const as = await connect(A); sockets.push(as)
  await emit(os, 'channel:join', { channelId: general }); await emit(as, 'channel:join', { channelId: general })
  const heard = []
  as.on('message:previewsHidden', (e) => heard.push(e))
  const sent = await emit(os, 'message:send', { channelId: general, content: `Watch this first: ${VIDEO}`, nonce: crypto.randomUUID() })
  check('someone else can’t take them away', 404, (await http(A.cookie, 'DELETE', `/api/messages/${sent.messageId}/previews`)).status)
  check('its sender can', 204, (await http(O.cookie, 'DELETE', `/api/messages/${sent.messageId}/previews`)).status)
  await sleep(200)
  check('…the channel hears it', [sent.messageId], heard.map((e) => e.id))
  const history = (await http(A.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).json.messages
  check('…and history says so', true, history.find((m) => m.id === sent.messageId)?.previewsHidden)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  await query(`delete from link_previews where url = $1`, [VIDEO])
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of [O, A, C]) await deleteAccount(u)
}
await finish()
