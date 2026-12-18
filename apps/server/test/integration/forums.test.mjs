// 0.9.11: forum channels. A channel of posts, each a title, a first message
// and its replies; tags (a moderators' one, a required one), locking,
// closing (a reply reopens), pinning (two at most), the two orders, and who
// may do what: Send messages starts a post, Send messages in threads
// replies, Manage threads runs anyone's.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep, setRank, BASE, ORIGIN, seededRole } from './helpers.mjs'

const P = 'it-forum'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Forum Owner'), M = await signUp(P, 'mod', 'Forum Mod'), A = await signUp(P, 'a', 'Forum Ines'), B = await signUp(P, 'b', 'Forum Bo')
const X = await signUp(P, 'x', 'Forum Outsider')
const sockets = []
const SEND = 2n, THREADS = 1n << 28n
let serverId, movedId

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Forum Server' })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`, general = created.defaultChannelId
  await joinByInvite(O, serverId, M, A, B)
  // This suite posts a lot at once: the spam limits aren't what it's about.
  await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: false })
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const everyone = roles.find((r) => r.position === 0), moderator = seededRole(roles, 'proctor')
  await http(O.cookie, 'PUT', `${base}/roles/${moderator.id}/members/${M.id}`)

  // ------------------------------------------------------------ a forum channel, its settings and tags
  const made = await http(O.cookie, 'POST', `${base}/channels`, { name: 'help', type: 'forum', topic: 'Say what you tried. One question a post.' })
  check('a forum is a kind of channel', [201, 'forum'], [made.status, made.json?.channel?.type])
  const forum = made.json.channel.id, f = `${base}/channels/${forum}`
  check('a member can’t make tags', 403, (await http(A.cookie, 'POST', `${f}/tags`, { name: 'Tools' })).status)
  const tag = async (body) => (await http(O.cookie, 'POST', `${f}/tags`, body)).json.tag
  const tools = await tag({ name: 'Tools', color: 'iris' }), finishing = await tag({ name: 'Finishing', color: 'amber' }), solved = await tag({ name: 'Solved', color: 'pine', moderated: true })
  check('tags are made in order', [['Tools', 0, false], ['Finishing', 1, false], ['Solved', 2, true]], [tools, finishing, solved].map((t) => [t.name, t.position, t.moderated]))
  check('one name once, whatever its case', 409, (await http(O.cookie, 'POST', `${f}/tags`, { name: 'tools' })).status)
  check('a tag of another kind of channel: none', 404, (await http(O.cookie, 'POST', `${base}/channels/${general}/tags`, { name: 'Nope' })).status)
  check('forum settings are a forum’s', [200, 400], [(await http(O.cookie, 'PATCH', f, { forumRequireTag: true, forumSort: 'activity' })).status, (await http(O.cookie, 'PATCH', `${base}/channels/${general}`, { forumRequireTag: true })).status])
  const listed = (await http(A.cookie, 'GET', `${base}/channels`)).json.channels.find((c) => c.id === forum)
  check('the channel list carries them', [true, 'activity', 'forum'], [listed.forumRequireTag, listed.forumSort, listed.type])

  // ------------------------------------------------------------ posting
  const os = await connect(O), ms = await connect(M), as = await connect(A), bs = await connect(B)
  sockets.push(os, ms, as, bs)
  for (const s of [os, ms, as, bs]) await emit(s, 'channel:join', { channelId: forum })
  const heard = []
  bs.on('forum:post', (e) => heard.push(e))
  const send = (s, body) => emit(s, 'message:send', { channelId: forum, nonce: crypto.randomUUID(), ...body })
  check('a post needs a title', [false, 'TITLE_NEEDED'], (({ success, code }) => [success, code])(await send(as, { content: 'no title' })))
  check('…and, here, a tag', [false, 'TAGS'], (({ success, code }) => [success, code])(await send(as, { title: 'Bandsaw drifts', content: 'It pulls left.' })))
  check('a moderators’ tag isn’t a member’s to set', false, (await send(as, { title: 'Bandsaw drifts', content: 'It pulls left.', tagIds: [solved.id] })).success)
  check('another forum’s tag is refused', false, (await send(as, { title: 'Bandsaw drifts', content: 'It pulls left.', tagIds: [crypto.randomUUID()] })).success)
  const first = await send(as, { title: 'Bandsaw blade keeps drifting left', content: 'New blade, tension by the book, still pulls about **3 mm**.', tagIds: [tools.id] })
  check('a post is made', true, first.success)
  const p1 = first.messageId
  await sleep(150)
  check('the forum hears of it', [{ channelId: forum, postId: p1, kind: 'created' }], heard)
  const p2 = (await send(bs, { title: 'What finish for an outdoor bench?', content: 'Oak, under the porch roof.', tagIds: [finishing.id] })).messageId
  const p3 = (await send(os, { title: 'Read first: how to ask', content: 'Say what you are making.', tagIds: [tools.id, finishing.id] })).messageId

  const posts = async (who, qs = '') => (await http(who.cookie, 'GET', `${f}/posts${qs}`)).json
  let list = await posts(A)
  check('the list: newest activity first, each with its title, tags, author and an excerpt without the Markdown', [
    ['Read first: how to ask', 2, 'Forum Owner'], ['What finish for an outdoor bench?', 1, 'Forum Bo'], ['Bandsaw blade keeps drifting left', 1, 'Forum Ines'],
  ], list.posts.map((p) => [p.title, p.tagIds.length, p.author?.name]))
  check('…the excerpt', 'New blade, tension by the book, still pulls about 3 mm.', list.posts[2].excerpt)
  check('…with the counts, the forum’s tags and what it asks', [3, 0, 3, true, 'activity'], [list.open, list.closed, list.tags.length, list.requireTag, list.sort])

  // ------------------------------------------------------------ replies, and the order
  const reply = await send(bs, { content: 'Check the tracking first.', parentId: p1 })
  check('a reply goes in the post', true, reply.success)
  list = await posts(A)
  check('latest activity: the post just replied in is first', ['Bandsaw blade keeps drifting left', 1, 'Forum Bo'], [list.posts[0].title, list.posts[0].replies, list.posts[0].lastReplier])
  check('…and unread for its author, who follows it', true, list.posts[0].unread)
  check('by newest: as they were made', ['Read first: how to ask', 'What finish for an outdoor bench?', 'Bandsaw blade keeps drifting left'], (await posts(A, '?sort=newest')).posts.map((p) => p.title))
  check('by tag', ['Bandsaw blade keeps drifting left', 'Read first: how to ask'], (await posts(A, `?tag=${tools.id}`)).posts.map((p) => p.title))
  check('by a word in the title or the text', [['What finish for an outdoor bench?'], ['Bandsaw blade keeps drifting left']], [(await posts(A, '?q=outdoor')).posts.map((p) => p.title), (await posts(A, '?q=tension')).posts.map((p) => p.title)])
  const history = (await http(A.cookie, 'GET', `${f}/messages`)).json.messages
  check('the channel’s history is its posts, each carrying its post', [3, 'Bandsaw blade keeps drifting left'], [history.length, history.find((m) => m.id === p1)?.post?.title])
  const thread = (await http(A.cookie, 'GET', `${f}/messages/${p1}/thread`)).json
  check('a post opens as its first message and its replies', ['Bandsaw blade keeps drifting left', [tools.id], 1, false], [thread.parent.post?.title, thread.parent.post?.tagIds, thread.replies.length, thread.parent.threadLocked])

  // ------------------------------------------------------------ what its author may do
  const patch = (who, id, body) => http(who.cookie, 'PATCH', `${f}/posts/${id}`, body)
  check('someone else can’t change a post', 403, (await patch(B, p1, { title: 'Mine now' })).status)
  check('its author renames it', [200, 'Bandsaw blade drifts left'], (({ status, json }) => [status, json?.post?.title])(await patch(A, p1, { title: 'Bandsaw blade drifts left' })))
  check('…and changes its tags, not to a moderators’ one', [200, 400], [(await patch(A, p1, { tagIds: [tools.id, finishing.id] })).status, (await patch(A, p1, { tagIds: [tools.id, solved.id] })).status])
  check('…and can’t take every tag off where one is asked for', 400, (await patch(A, p1, { tagIds: [] })).status)
  check('…but not lock or pin', [403, 403], [(await patch(A, p1, { locked: true })).status, (await patch(A, p1, { pinned: true })).status])

  // ------------------------------------------------------------ Manage threads
  check('a moderator marks it Solved', [200, true], (({ status, json }) => [status, json?.post?.tagIds.includes(solved.id)])(await patch(M, p1, { tagIds: [tools.id, solved.id] })))
  check('its author keeps the moderators’ tag when changing the rest', [200, true], (({ status, json }) => [status, json?.post?.tagIds.includes(solved.id)])(await patch(A, p1, { tagIds: [finishing.id] })))
  check('pinned: up to two', [200, 200, 409], [(await patch(M, p3, { pinned: true })).status, (await patch(M, p2, { pinned: true })).status, (await patch(M, p1, { pinned: true })).status])
  list = await posts(A)
  check('pinned posts lead the list', [true, true, false], list.posts.map((p) => !!p.pinnedAt))
  await patch(M, p2, { pinned: false })

  // Locked: no more replies
  check('locked', [200, true], (({ status, json }) => [status, json?.post?.locked])(await patch(M, p1, { locked: true })))
  check('nobody replies in a locked post', [false, 'THREAD_LOCKED'], (({ success, code }) => [success, code])(await send(bs, { content: 'one more', parentId: p1 })))
  check('…its author can’t change it either', 403, (await patch(A, p1, { title: 'x' })).status)
  await patch(M, p1, { locked: false })

  // Closed: out of the open list; a reply opens it again
  check('its author closes it', [200, true], (({ status, json }) => [status, !!json?.post?.closedAt])(await patch(A, p1, { closed: true })))
  list = await posts(A)
  check('it leaves the open list for the closed one', [[false, 2, 1], ['Bandsaw blade drifts left']], [[list.posts.some((p) => p.id === p1), list.open, list.closed], (await posts(A, '?state=closed')).posts.map((p) => p.title)])
  check('a reply opens it again', [true, 3], [(await send(bs, { content: 'Still drifting?', parentId: p1 })).success, (await posts(A)).open])

  // ------------------------------------------------------------ permissions in the forum
  await http(O.cookie, 'PUT', `${f}/permissions/role/${everyone.id}`, { allow: THREADS.toString(), deny: SEND.toString() })
  check('where Send messages is denied, a member can’t start a post', false, (await send(bs, { title: 'Can I?', content: 'no', tagIds: [tools.id] })).success)
  check('…and can still reply in one', true, (await send(bs, { content: 'yes', parentId: p2 })).success)
  await http(O.cookie, 'PUT', `${f}/permissions/role/${everyone.id}`, { allow: '0', deny: '0' })

  // ------------------------------------------------------------ a thread in a text channel locks the same way
  for (const s of [os, bs, as]) await emit(s, 'channel:join', { channelId: general })
  const top = await emit(os, 'message:send', { channelId: general, content: 'a message with a thread', nonce: crypto.randomUUID() })
  const lock = (who, locked) => http(who.cookie, 'PUT', `${base}/channels/${general}/messages/${top.messageId}/thread-lock`, { locked })
  // bit: server MANAGE_THREADS refused
  check('a member can’t lock a thread', 403, (await lock(B, true)).status)
  // bit: server MANAGE_THREADS granted
  check('a moderator can', 204, (await lock(M, true)).status)
  check('a locked thread takes no reply', [false, 'THREAD_LOCKED'], (({ success, code }) => [success, code])(await emit(bs, 'message:send', { channelId: general, content: 'reply', parentId: top.messageId, nonce: crypto.randomUUID() })))
  check('…and says so in history', true, (await http(B.cookie, 'GET', `${base}/channels/${general}/messages`)).json.messages.find((m) => m.id === top.messageId)?.threadLocked)
  const unlocked = await lock(M, false)
  // (someone else: the same words twice from one person trips the spam limit)
  const after = await emit(as, 'message:send', { channelId: general, content: 'now that it is open again', parentId: top.messageId, nonce: crypto.randomUUID() })
  check('unlocked, it does', [204, true], [unlocked.status, after.success || after])
  const plain = await emit(as, 'message:send', { channelId: general, title: 'Not a post', content: 'An ordinary message, title and all.', nonce: crypto.randomUUID() })
  check('a title means nothing outside a forum', [true, 0], [plain.success || plain.error, (await query(`select count(*)::int as n from forum_posts where channel_id = $1`, [general]))[0].n])

  // ------------------------------------------------------------ a webhook posts into a forum
  const hook = (await http(O.cookie, 'POST', `${f}/webhooks`, { name: 'Build Bot' })).json.webhook
  const hooked = async (body) => { const res = await fetch(hook.url.replace(ORIGIN, BASE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, json: await res.json().catch(() => null) } }
  const named = await hooked({ thread_name: 'Build 214 failed', content: 'The **lint** step failed on main.' })
  const unnamed = await hooked({ content: 'Nightly backup finished\nAll 14 volumes, 3 minutes.' })
  check('a webhook’s post takes Discord’s thread_name as its title, or its first line', [201, 201, 'Build 214 failed', 'Nightly backup finished'],
    [named.status, unnamed.status, ...(await query(`select title from forum_posts where message_id = any($1::uuid[]) order by title`, [[named.json.id, unnamed.json.id]])).map((r) => r.title)])
  check('…and is in the list like any post', true, (await posts(A)).posts.some((p) => p.title === 'Build 214 failed' && p.author?.name === 'Build Bot'))

  // ------------------------------------------------------------ the server archive carries a forum
  const settled = async (who, url, key) => { for (let i = 0; i < 100; i++) { const job = (await http(who.cookie, 'GET', url)).json[key]; if (!job || job.status !== 'working') return job; await sleep(300) } }
  await http(O.cookie, 'POST', `${base}/export`, { includeFiles: false })
  await settled(O, `${base}/export`, 'export')
  const archive = new Uint8Array(await (await fetch(`${BASE}${base}/export/download`, { headers: { cookie: O.cookie, origin: ORIGIN } })).arrayBuffer())
  // Someone who may import, with a server slot free, takes it in (its Master already owns one)
  await setRank(X.id, 'admin')
  const form = new FormData()
  form.append('file', new Blob([archive], { type: 'application/zip' }), 'archive.zip')
  const up = await (await fetch(`${BASE}/api/server-imports`, { method: 'POST', body: form, headers: { cookie: X.cookie, origin: ORIGIN } })).json()
  await http(X.cookie, 'POST', `/api/server-imports/${up.import?.id}/start`, { confirm: true })
  const job = await settled(X, '/api/server-imports', 'import')
  movedId = job?.serverId
  const moved = movedId ? (await http(X.cookie, 'GET', `/api/servers/${movedId}/channels`)).json.channels.find((c) => c.name === 'help') : null
  check('an exported server, imported again, has its forum with what it asks of a post', ['ready', 'forum', true], [job?.status, moved?.type, moved?.forumRequireTag])
  const there = moved ? (await http(X.cookie, 'GET', `/api/servers/${movedId}/channels/${moved.id}/posts?sort=newest`)).json : { posts: [], tags: [] }
  const name = (id) => there.tags.find((t) => t.id === id)?.name
  check('…its tags, the moderators’ one marked', [['Tools', false], ['Finishing', false], ['Solved', true]], there.tags.map((t) => [t.name, t.moderated]))
  check('…and its posts with their titles, tags, pins and replies', [['Read first: how to ask', ['Finishing', 'Tools'], true, 0], ['Bandsaw blade drifts left', ['Finishing', 'Solved'], false, 2]],
    there.posts.filter((p) => /Read first|Bandsaw/.test(p.title)).map((p) => [p.title, p.tagIds.map(name).sort(), !!p.pinnedAt, p.replies]))

  // ------------------------------------------------------------ tags changing under posts, outsiders, deleting
  check('a tag renamed and recolored', [200, 'Hand tools'], (({ status, json }) => [status, json?.tag?.name])(await http(O.cookie, 'PATCH', `${f}/tags/${tools.id}`, { name: 'Hand tools', color: 'ocean' })))
  check('the tags with how many posts carry each', [['Hand tools', 1], ['Finishing', 3], ['Solved', 1]], (await http(O.cookie, 'GET', `${f}/tags`)).json.tags.map((t) => [t.name, t.posts]))
  check('a deleted tag comes off its posts', [204, false], [(await http(O.cookie, 'DELETE', `${f}/tags/${tools.id}`)).status, (await posts(A)).posts.some((p) => p.tagIds.includes(tools.id))])
  check('a list is read in one read of up to 50 posts, never 51, as since 0.9.6 (0.10.2 fix round 1)', [200, 400, 400], [(await http(A.cookie, 'GET', `${f}/posts?limit=50`)).status, (await http(A.cookie, 'GET', `${f}/posts?limit=51`)).status, (await http(A.cookie, 'GET', `${f}/posts?limit=0`)).status])
  check('someone outside the server sees none of it', [404, 404], [(await http(X.cookie, 'GET', `${f}/posts`)).status, (await http(X.cookie, 'PATCH', `${f}/posts/${p1}`, { title: 'x' })).status])
  check('deleting a post’s first message takes it off the list', [true, 4], [(await http(O.cookie, 'DELETE', `${f}/messages/${p3}`)).status < 300, (await posts(A)).open])
  check('the audit log has what the moderator did to someone else’s post', ['post.lock', 'post.unlock', 'post.pin'].sort(), [...new Set((await query(`select action from audit_log where server_id = $1 and action like 'post.%'`, [serverId])).map((r) => r.action))].sort())
} catch (err) {
  check('the suite ran to the end', 'no error', String(err?.stack ?? err).slice(0, 400))
} finally {
  for (const s of sockets) s.disconnect()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  if (movedId) await http(X.cookie, 'DELETE', `/api/servers/${movedId}`)
  for (const u of [O, M, A, B, X]) await deleteAccount(u)
  await finish()
}
