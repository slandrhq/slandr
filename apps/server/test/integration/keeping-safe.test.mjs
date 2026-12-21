// Keeping servers safe, the second round (0.9.12): filters with an answer
// each (refuse, time out, hold for a moderator, let through and report),
// their channels and the roles they skip, dressed-up spellings, every kind
// of text, link rules, the spam limits' own numbers, and held messages.
// 0.10.0 (S9): whatever a word says and whatever a message says, reading it takes no time to speak of.
import {
  BASE, check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep, T, seededRole } from './helpers.mjs'

const P = 'it-keep'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Keep Owner'), Mo = await signUp(P, 'mod', 'Keep Mod'), A = await signUp(P, 'a', 'Rafe Keep'), B = await signUp(P, 'b', 'Ines Keep')
const users = [O, Mo, A, B]
const sockets = []
let serverId
try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: `Keep ${T}` })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`
  const general = created.defaultChannelId
  await joinByInvite(O, serverId, Mo, A, B)
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  await http(O.cookie, 'PUT', `${base}/roles/${seededRole(roles, 'proctor').id}/members/${Mo.id}`)
  const regulars = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Regulars' })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${regulars.id}/members/${B.id}`)
  const swap = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'swap-meet', type: 'text' })).json.channel
  const help = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'help', type: 'forum' })).json.channel
  await query(`update server_members set joined_at = now() - interval '2 hours' where server_id = $1`, [serverId])
  await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: false })

  const s = {}
  for (const u of users) { s[u.id] = await connect(u); sockets.push(s[u.id]); for (const c of [general, swap.id, help.id]) await emit(s[u.id], 'channel:join', { channelId: c }) }
  const post = (u, content, channelId = general, more = {}) => emit(s[u.id], 'message:send', { channelId, content, nonce: crypto.randomUUID(), ...more })
  const heard = []
  s[B.id].on('message:new', (m) => heard.push(m))
  const notices = []
  s[A.id].on('user:notice', (n) => notices.push(n))
  const history = async (u, channelId = general) => (await http(u.cookie, 'GET', `${base}/channels/${channelId}/messages`)).json.messages.map((m) => m.content)
  const filter = (who, body) => http(who.cookie, 'POST', `${base}/filters`, body)
  const change = (id, body) => http(O.cookie, 'PUT', `${base}/filters/${id}`, body)
  const safety = async (who = O) => (await http(who.cookie, 'GET', `${base}/safety`)).json

  // ------------------------------------------------------------ a filter: its words and its answer
  check('a member can’t make a filter', 403, (await filter(A, { name: 'Selling', words: ['for sale'] })).status)
  check('…nor a moderator without Manage server', 403, (await filter(Mo, { name: 'Selling', words: ['for sale'] })).status)
  check('a filter needs a name', 400, (await filter(O, { words: ['for sale'] })).status)
  check('a * only at the end of a word', 400, (await filter(O, { name: 'Selling', words: ['fo*r sale'] })).status)
  const selling = await filter(O, { name: 'Selling', words: ['for sale', 'FOR SALE', 'wts', 'paypal me'], allowed: ['not for sale'] })
  check('a filter: its words once each, refusing, with dressed-up spellings', [201, 3, 'refuse', true, 'all'],
    [selling.status, selling.json.filter?.words.length, selling.json.filter?.action, selling.json.filter?.loose, selling.json.filter?.scope])
  const sid = selling.json.filter.id
  const listed = await safety(Mo)
  check('moderators see the filters and the rules', [1, 6, 10, 'any'], [listed.filters.length, listed.spam.burstMax, listed.raid.joins, listed.links.sites])
  check('members don’t', 403, (await http(A.cookie, 'GET', `${base}/safety`)).status)
  // Manage server alone reads it too, as it changes the settings (0.10.0 F9a, S119; decided 2026-11-03):
  // the same view PATCH answers
  const settings = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Settings', permissions: String(1n << 12n) })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${settings.id}/members/${A.id}`)
  const read = await http(A.cookie, 'GET', `${base}/safety`)
  check('…but Manage server alone reads what PATCH answers', [200, JSON.stringify((await http(A.cookie, 'PATCH', `${base}/safety`, {})).json)], [read.status, JSON.stringify(read.json)])
  await http(O.cookie, 'DELETE', `${base}/roles/${settings.id}`)
  check('…and without it again, not', 403, (await http(A.cookie, 'GET', `${base}/safety`)).status)

  let r = await post(A, 'Router table FOR SALE, barely used')
  check('a message with a filtered phrase isn’t posted', [false, 'WORD_FILTER', 'for sale', 'server'], [r.success, r.code, r.limit?.word, r.limit?.whose])
  check('…and the sender is told which word, and by whom', true, r.error.includes(`Keep ${T} doesn’t allow “for sale”`))
  r = await post(A, 'f0r  s4le: one lathe')
  check('numbers for letters are read through', [false, 'for sale'], [r.success, r.limit?.word])
  r = await post(A, 'f o r s a l e, cheap')
  check('letters spelled apart too', false, r.success)
  r = await post(A, 'forrr saaale!!')
  check('…and letters held down', false, r.success)
  check('whole words only', true, (await post(A, 'he forsook the sales team; wtsomething')).success)
  check('an allowed phrase goes through', true, (await post(A, 'this one is not for sale')).success)
  check('the Master is read like anyone', false, (await post(O, 'wts a planer')).success)
  check('nothing was reported: the filter didn’t ask', 0, (await query(`select 1 from reports where server_id = $1`, [serverId])).length)

  // strict matching, as 0.6.0's word filters were
  await change(sid, { name: 'Selling', words: ['for sale', 'wts', 'paypal me'], loose: false })
  check('without dressed-up spellings, f0r s4le passes', true, (await post(A, 'f0r s4le')).success)
  check('…and the plain words don’t', false, (await post(A, 'it is for sale')).success)

  // ------------------------------------------------------------ where it reads, and whom it skips
  let ch = await change(sid, { name: 'Selling', words: ['for sale', 'wts', 'paypal me'], scope: 'except', channelIds: [swap.id, crypto.randomUUID()], exemptRoleIds: [regulars.id, crypto.randomUUID()] })
  check('all but #swap-meet, skipping Regulars; ids from elsewhere are dropped', [200, 'except', 1, 1], [ch.status, ch.json.filter.scope, ch.json.filter.channelIds.length, ch.json.filter.exemptRoleIds.length])
  check('selling is fine in #swap-meet', true, (await post(A, 'lathe for sale', swap.id)).success)
  check('…and still refused in #general', false, (await post(A, 'lathe for sale')).success)
  check('a skipped role posts it anywhere', true, (await post(B, 'chisels for sale')).success)
  check('a moderator isn’t skipped unless a role of theirs is named', false, (await post(Mo, 'saw for sale')).success)
  await change(sid, { name: 'Selling', words: ['for sale', 'wts', 'paypal me'], scope: 'only', channelIds: [swap.id] })
  check('only #swap-meet: refused there', false, (await post(A, 'vise for sale', swap.id)).success)
  check('…and fine in #general', true, (await post(A, 'vise for sale')).success)
  await change(sid, { name: 'Selling', words: ['for sale', 'wts', 'paypal me'], report: true })
  r = await post(A, 'bench for sale')
  check('refused and reported', [false, 1], [r.success, (await query(`select 1 from reports where server_id = $1 and kind = 'filter' and snapshot->>'filter' = 'Selling' and snapshot->>'pattern' = 'for sale'`, [serverId])).length])
  const reportList = (await http(Mo.cookie, 'GET', `${base}/reports`)).json.reports
  check('the report says what caught it', true, /Wasn’t posted: it matched the filter Selling \(“for sale”\)/.test(reportList[0]?.message?.content ?? ''))

  // ------------------------------------------------------------ refuse and time out
  const rude = (await filter(O, { name: 'Rude', words: ['zonk'], action: 'timeout', timeoutMinutes: 10 })).json.filter
  r = await post(A, 'you zonk')
  check('refused, with a timeout that starts at once', [false, 'WORD_FILTER', true, 10], [r.success, r.code, !!r.limit?.until, r.limit?.minutes])
  check('…and the sentence says so', true, /timed out for 10 minutes/.test(r.error))
  r = await post(A, 'sorry')
  check('…then nothing but reading', 'TIMED_OUT', r.code)
  await http(O.cookie, 'DELETE', `${base}/members/${A.id}/timeout`)
  r = await post(O, 'zonk yourself')
  check('the Master is refused, but no timeout holds the Master', [false, false], [r.success, !!r.limit?.until])
  await http(O.cookie, 'DELETE', `${base}/filters/${rude.id}`)

  // ------------------------------------------------------------ hold it for a moderator
  const scam = (await filter(O, { name: 'Scam talk', words: ['free nitro', 'steam gift*'], action: 'hold' })).json.filter
  heard.length = 0
  r = await post(A, 'Got a spare one. Also there’s a steam gift going round, DM me')
  check('a held message is taken, and not posted', [true, undefined, true], [r.success, r.messageId, !!r.held?.id])
  await sleep(150)
  check('nobody else hears it', 0, heard.length)
  check('…and it isn’t in the channel', false, (await history(B)).some((c) => c.includes('steam gift')))
  let mineHeld = (await http(A.cookie, 'GET', `/api/channels/${general}/held`)).json.held
  check('the sender sees it waiting', [1, r.held.id], [mineHeld.length, mineHeld[0]?.id])
  check('…and nobody else’s', 0, (await http(B.cookie, 'GET', `/api/channels/${general}/held`)).json.held.length)
  let waiting = (await http(Mo.cookie, 'GET', `${base}/held`)).json.held
  check('a moderator sees it in the queue, with what held it', [1, 'Scam talk', 'steam gift', 'Rafe Keep', 'chat'],
    [waiting.length, waiting[0]?.heldBy, waiting[0]?.hit, waiting[0]?.author.name, waiting[0]?.channelName])
  check('someone without Manage messages sees nothing waiting', 0, (await http(B.cookie, 'GET', `${base}/held`)).json.held.length)
  check('…and can’t post it', 404, (await http(B.cookie, 'POST', `${base}/held/${r.held.id}/post`)).status)
  check('search doesn’t find it', 0, ((await http(Mo.cookie, 'GET', `${base}/search?q=${encodeURIComponent('steam gift')}`)).json.results ?? []).length)
  const posted = await http(Mo.cookie, 'POST', `${base}/held/${r.held.id}/post`)
  await sleep(200)
  const arrived = heard.find((m) => m.id === posted.json?.messageId)
  check('posted by a moderator, it arrives as new, in its sender’s name, with when it was really sent', [200, A.id, true], [posted.status, arrived?.author?.id, !!arrived?.heldSentAt])
  check('…and is in the channel', true, (await history(B)).some((c) => c.includes('steam gift')))
  check('the queue is empty again, and so is the sender’s', [0, 0], [(await http(Mo.cookie, 'GET', `${base}/held`)).json.held.length, (await http(A.cookie, 'GET', `/api/channels/${general}/held`)).json.held.length])
  check('answering twice is refused', 409, (await http(Mo.cookie, 'POST', `${base}/held/${r.held.id}/post`)).status)

  // A moderator of one channel sees what waits there, however many older ones wait elsewhere (the list gives 200 at most)
  const wait = (channelId, n, ago) => query(`insert into held_messages (server_id, channel_id, author_id, nonce, content, held_by, filter_name, created_at)
    select $1, $2, $3, gen_random_uuid()::text, 'waiting ' || g, 'filter', 'Selling', now() - $5::interval from generate_series(1, $4::int) g`, [serverId, channelId, A.id, n, ago])
  await http(O.cookie, 'PUT', `${base}/channels/${swap.id}/moderators/${B.id}`)
  await wait(general, 200, '2 hours')
  await wait(swap.id, 1, '1 hour')
  check('a channel’s own moderator sees what waits there behind 200 older ones elsewhere', [swap.id], (await http(B.cookie, 'GET', `${base}/held`)).json.held.map((h) => h.channelId))
  const firstOnes = (await http(O.cookie, 'GET', `${base}/held`)).json.held
  check('…and who answers everywhere sees the oldest 200', [200, 0], [firstOnes.length, firstOnes.filter((h) => h.channelId !== general).length])
  await query(`delete from held_messages where server_id = $1 and content like 'waiting %'`, [serverId])
  await http(O.cookie, 'DELETE', `${base}/channels/${swap.id}/moderators/${B.id}`)

  r = await post(A, 'claim your fr33 n1tro here')
  check('a dressed-up spelling is held too', true, !!r.held)
  waiting = (await http(Mo.cookie, 'GET', `${base}/held`)).json.held
  check('…the queue names the word, with nothing to mark in the text', ['free nitro', null], [waiting[0]?.word, waiting[0]?.hit])
  notices.length = 0
  const no = await http(Mo.cookie, 'POST', `${base}/held/${r.held.id}/refuse`, { note: 'No giveaways here.', timeoutMinutes: 10 })
  await sleep(200)
  const told = notices.find((n) => n.kind === 'held')
  check('turned down with a note and a timeout', [204, 'No giveaways here.', 'claim your fr33 n1tro here', 'chat'], [no.status, told?.held?.note, told?.held?.content, told?.held?.channelName])
  check('…the sender is timed out', 'TIMED_OUT', (await post(A, 'hm')).code)
  await http(O.cookie, 'DELETE', `${base}/members/${A.id}/timeout`)
  check('…and it never reached the channel', false, (await history(B)).some((c) => c.includes('n1tro')))
  // 0.9.14: a held message's notice is never folded into the next (each carries the only copy of someone's words)
  r = await post(A, 'free nitro, one more time')
  notices.length = 0
  await http(Mo.cookie, 'POST', `${base}/held/${r.held.id}/refuse`, {})
  await sleep(200)
  check('a second message turned down: both notices wait, neither replaced', [2, undefined], [
    (await http(A.cookie, 'GET', '/api/users/me/notices')).json.notices.filter((n) => n.kind === 'held').length, notices.find((n) => n.kind === 'held')?.replaces])
  check('a moderator can’t time out someone above them this way', 403, await (async () => {
    const h = await post(O, 'free nitro for the shop')
    return (await http(Mo.cookie, 'POST', `${base}/held/${h.held.id}/refuse`, { timeoutMinutes: 10 })).status
  })())

  r = await post(A, 'free nitro, last call')
  check('the sender takes a waiting message back', 204, (await http(A.cookie, 'DELETE', `/api/held/${r.held.id}`)).status)
  check('…nobody else can', 404, await (async () => {
    const h = await post(A, 'free nitro again')
    const status = (await http(B.cookie, 'DELETE', `/api/held/${h.held.id}`)).status
    await http(A.cookie, 'DELETE', `/api/held/${h.held.id}`)
    return status
  })())

  // a held reply in a thread, and a held forum post with its title
  const top = await post(B, 'thread starter')
  r = await post(A, 'free nitro in a thread', general, { parentId: top.messageId })
  check('a reply in a thread is held', true, !!r.held && r.held.parentId === top.messageId)
  check('…and posts into the thread', 200, (await http(Mo.cookie, 'POST', `${base}/held/${r.held.id}/post`)).status)
  check('…as a reply', top.messageId, (await query(`select parent_id from messages where content = 'free nitro in a thread'`))[0]?.parent_id)
  r = await post(A, 'how do I fix the fence', help.id, { title: 'Free nitro for whoever fixes my fence' })
  check('a forum post is held for its title', [true, 'Free nitro for whoever fixes my fence'], [!!r.held, r.held?.title])
  const postedPost = await http(Mo.cookie, 'POST', `${base}/held/${r.held.id}/post`)
  check('…and posted, it is a post with that title', 'Free nitro for whoever fixes my fence', (await query(`select title from forum_posts where message_id = $1`, [postedPost.json.messageId]))[0]?.title)

  // three days without an answer
  r = await post(A, 'free nitro nobody will answer')
  await query(`update held_messages set created_at = now() - interval '4 days' where id = $1`, [r.held.id])
  check('what nobody answers in three days is left for the sweep', 'waiting', (await query(`select status from held_messages where id = $1`, [r.held.id]))[0].status)

  // ------------------------------------------------------------ what can't wait
  r = await post(A, '', general, { poll: { question: 'What should the raffle prize be?', answers: [{ text: 'a plane' }, { text: 'free nitro for everyone' }], hours: 24 } })
  check('a poll that meets a holding filter is refused: it can’t wait', [false, 'WORD_FILTER', true], [r.success, r.code, /a poll can’t wait for one/.test(r.error ?? '')])
  r = await post(A, '', general, { poll: { question: 'Anything for sale?', answers: [{ text: 'yes' }, { text: 'no' }], hours: 24 } })
  check('a poll’s question is read too (it used to become the message after the check)', [false, 'WORD_FILTER'], [r.success, r.code])
  await change(sid, { name: 'Selling', words: ['for sale', 'wts', 'paypal me'] })
  r = await post(A, 'the fence drifts 2 mm', help.id, { title: 'Table saw for sale? Or how do I fix the fence' })
  check('a forum post’s title is read', [false, 'WORD_FILTER'], [r.success, r.code])
  const fine = await post(A, 'an honest message')
  const edit = await http(A.cookie, 'PATCH', `${base}/channels/${general}/messages/${fine.messageId}`, { content: 'free nitro, honest' })
  check('an edit can’t wait either', [403, 'WORD_FILTER'], [edit.status, edit.json?.code])

  // ------------------------------------------------------------ let it through and report it
  await filter(O, { name: 'Spoilers', words: ['the ending'], action: 'report' })
  const before = (await query(`select 1 from reports where server_id = $1`, [serverId])).length
  r = await post(A, 'I loved the ending of that build video')
  const rep = await query(`select message_id, snapshot from reports where server_id = $1 and snapshot->>'filter' = 'Spoilers'`, [serverId])
  check('posted as usual, and a report points at it', [true, before + 1, r.messageId, true], [r.success, (await query(`select 1 from reports where server_id = $1`, [serverId])).length, rep[0]?.message_id, rep[0]?.snapshot.letThrough])
  // the strictest answer wins
  r = await post(A, 'the ending: everything for sale')
  check('caught by two filters, the stricter one answers', [false, 'WORD_FILTER'], [r.success, r.code])

  // ------------------------------------------------------------ link rules
  const links = (rules) => http(O.cookie, 'PATCH', `${base}/safety`, { links: { invites: false, scam: false, sites: 'any', siteList: [], noLinkChannelIds: [], action: 'refuse', timeoutMinutes: 10, report: false, exemptRoleIds: [], ...rules } })
  check('link rules need Manage server', 403, (await http(Mo.cookie, 'PATCH', `${base}/safety`, { links: { invites: true } })).status)
  check('a site that isn’t one is refused', 400, (await links({ sites: 'only', siteList: ['not a site'] })).status)
  let set = await links({ invites: true, exemptRoleIds: [regulars.id] })
  check('no invites to other servers', [200, true], [set.status, set.json.links.invites])
  r = await post(A, 'better shop talk over here: maplegrove.example/i/k2Qh7')
  check('an invite to another instance isn’t posted', [false, 'LINK_RULE', 'invite'], [r.success, r.code, r.limit?.why])
  check('…and the sender is told', true, /doesn’t take invites to other servers/.test(r.error))
  check('a Discord invite neither', false, (await post(A, 'join discord.gg/abcdef')).success)
  const ownInvite = (await http(O.cookie, 'POST', `${base}/invites`, {})).json.invite
  check('an invite to this server always is', true, (await post(A, `bring a friend: http://localhost:5173/i/${ownInvite.code}`)).success)
  const elsewhere = (await http(O.cookie, 'POST', '/api/servers', { name: `Keep other ${T}` })).json.server
  const otherInvite = (await http(O.cookie, 'POST', `/api/servers/${elsewhere.id}/invites`, {})).json.invite
  check('an invite to another server here isn’t', false, (await post(A, `or this: http://localhost:5173/i/${otherInvite.code}`)).success)
  check('a skipped role posts one', true, (await post(B, 'maplegrove.example/i/k2Qh7')).success)
  check('other links are fine', true, (await post(A, 'see https://woodgears.example/jigs')).success)

  set = await links({ sites: 'only', siteList: ['https://www.YouTube.com/watch?v=1', 'woodgears.example'] })
  check('only named sites, kept by their names', ['youtube.com', 'woodgears.example'], set.json.links.siteList)
  check('a named site', true, (await post(A, 'https://woodgears.example/jigs')).success)
  check('…a name under it', true, (await post(A, 'music.youtube.com/watch?v=abc')).success)
  r = await post(A, 'cheap bits: bit-barn.example/deal')
  check('…and no other, with or without https', [false, 'site'], [r.success, r.limit?.why])
  check('…or written out', false, (await post(A, 'go to bit-barn dot example')).success)
  check('a link to this instance itself passes', true, (await post(A, 'http://localhost:5173/servers/x')).success)
  check('no link at all is fine', true, (await post(A, 'no links here, e.g. main.rs')).success)
  set = await links({ sites: 'except', siteList: ['bit-barn.example'], action: 'hold' })
  r = await post(A, 'this is the jig: bit-barn.example/fence-jig')
  check('a link rule can hold too', true, !!r.held)
  waiting = (await http(Mo.cookie, 'GET', `${base}/held`)).json.held.filter((h) => h.by === 'links')
  check('…held by Links, with the link to mark', ['Links', 'bit-barn.example/fence-jig'], [waiting[0]?.heldBy, waiting[0]?.hit])
  await http(Mo.cookie, 'POST', `${base}/held/${r.held.id}/refuse`, {})
  set = await links({ noLinkChannelIds: [general], report: true })
  r = await post(A, 'https://woodgears.example')
  check('a channel that takes no links', [false, 'channel'], [r.success, r.limit?.why])
  check('…reported, as a link rule', 1, (await query(`select 1 from reports where server_id = $1 and kind = 'link' and reason = 'link-rule'`, [serverId])).length)
  check('…and other channels take them', true, (await post(A, 'https://woodgears.example', swap.id)).success)
  await links({})

  // ------------------------------------------------------------ the spam limits' own numbers
  check('the numbers need Manage server', 403, (await http(Mo.cookie, 'PATCH', `${base}/safety`, { spam: { burstMax: 3 } })).status)
  check('…within reason', 400, (await http(O.cookie, 'PATCH', `${base}/safety`, { spam: { burstMax: 1000 } })).status)
  set = await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: true, spam: { burstMax: 3, burstSeconds: 5, repeatMax: 3, repeatSeconds: 60, mentions: 5, timeoutMinutes: 60, report: false, exemptRoleIds: [regulars.id] } })
  check('a server sets its own', [200, 3, 60], [set.status, set.json.spam.burstMax, set.json.spam.timeoutMinutes])
  const burst = []
  for (let i = 0; i < 5; i++) burst.push(await post(A, `burst ${i} ${T}`))
  const tripped = burst.findIndex((b) => !b.success)
  check('the fourth message in five seconds trips it', [3, 'SPAM_LIMIT', 60], [tripped, burst[tripped]?.code, burst[tripped]?.limit?.minutes])
  check('…for an hour, as set', true, /timed out for 1 hour/.test(burst[tripped]?.error ?? ''))
  check('…with no report, as set', 0, (await query(`select 1 from reports where server_id = $1 and kind = 'spam'`, [serverId])).length)
  const calm = []
  for (let i = 0; i < 5; i++) calm.push(await post(B, `regular ${i} ${T}`))
  check('a skipped role isn’t counted', true, calm.every((c) => c.success))
  await http(O.cookie, 'DELETE', `${base}/members/${A.id}/timeout`)

  // ------------------------------------------------------------ the limit, and the log
  check('removing a filter', 204, (await http(O.cookie, 'DELETE', `${base}/filters/${scam.id}`)).status)

  // ------------------------------------------------------------ a word that would stall the server (0.10.0, S9)
  // (Nothing here is a spam limit's doing: A is free of them, so each message below reaches the filters)
  await http(O.cookie, 'PATCH', `${base}/safety`, { spamLimits: false })
  await http(O.cookie, 'DELETE', `${base}/members/${A.id}/timeout`)
  // What the walk, and then the second reader, found would take a server down, or a first fix refused
  const CHAIN = [...Array(19).fill('ilia'), 'x'].join(' ')
  const GLUED = `${'ilia'.repeat(9)}x`
  const walk = await filter(O, { name: 'The walk', words: ['ilililil', 'il'.repeat(6), 'ililil', 'il il il il', 'a4a4a4a4', 'i1i1i1i1', 'a* a* a*', 'ab* ab* ab* c', CHAIN, GLUED, 'milli*', 'lillian', 'free* nitro* gift* card', 'million', 'illegal'] })
  check('every one of those words saves, reading dressed-up spellings', [201, true], [walk.status, walk.json?.filter?.loose])
  const quick = async (text) => { const t0 = performance.now(); const said = await post(A, text); return [Math.round(performance.now() - t0), said] }
  for (const [what, text] of [
    ['the walk\'s message: 33 ones and a letter', `${'1'.repeat(33)}x`],
    ['the longest message anyone can send', `${'1'.repeat(3990)}x`],
    ['the reader\'s, against the phrase of 19', Array(19).fill('11111a').join(' ')],
    ['the reader\'s, against the same without spaces', '11111a'.repeat(10)],
  ]) {
    const [ms, said] = await quick(text)
    console.log(`      (${what}: ${ms} ms)`)
    // Answered as sent: it went through the filters and was posted, so its time is theirs
    check(`${what}: read in no time`, [true, true], [ms < 500, said.success])
  }
  check('those words still catch: any ending, dressed up', 'WORD_FILTER', (await post(A, 'm1ll10ns')).code)
  check('…a phrase of *, dressed up', 'WORD_FILTER', (await post(A, 'fr33dom n1tr0s g1fty card')).code)
  check('…and one written plainly', 'WORD_FILTER', (await post(A, 'ilililil indeed')).code)
  await http(O.cookie, 'DELETE', `${base}/filters/${walk.json.filter.id}`)
  // Everyday words, on the messages that held the server over a second before: anyone who can post can send these
  const everyday = await filter(O, { name: 'Everyday', words: ['million', 'illegal'] })
  for (const text of [`m${'|'.repeat(3990)}x`, `${'|'.repeat(3990)}x`]) {
    const [ms, said] = await quick(text)
    console.log(`      (an everyday word, a full message of |: ${ms} ms)`)
    check('an everyday word, a full message of |: read in no time', [true, true], [ms < 500, said.success])
  }
  await http(O.cookie, 'DELETE', `${base}/filters/${everyday.json.filter.id}`)
  // Normalized, not as typed: one character can become eighteen. Refused as saved; one already kept, and the reader's
  // allowed phrases, can't hold the server: this took it down for 80 seconds
  const E = '\uFDFA'
  check('a word that grows past the limit is refused', 400, (await filter(O, { name: 'Grows', words: [E.repeat(99)] })).status)
  check('…and an allowed phrase', 400, (await filter(O, { name: 'Grows', words: ['fine'], allowed: [E.repeat(99)] })).status)
  const kept = await filter(O, { name: 'Kept from before', words: ['zz'] })
  const heads = ['\u0627\u0644\u0644\u0647 \u0639\u0644\u064A\u0647 \u0648\u0633\u0644\u0645', '\u0639\u0644\u064A\u0647 \u0648\u0633\u0644\u0645', '\u0648\u0633\u0644\u0645']
  const phrases = ['\u0627\u0644\u0644\u0647', '\u0639\u0644\u064A\u0647', '\u0648\u0633\u0644\u0645\u0635\u0644\u0649', ...Array.from({ length: 30 }, (_, i) => `${heads[i % 3]}${E.repeat(85)}${String.fromCharCode(0x4e00 + i)}`)]
  await query(`update filters set words = $1, allowed = $2, updated_at = now() where id = $3`, [JSON.stringify([`${E.repeat(99)}x`, 'zz']), JSON.stringify(phrases), kept.json.filter.id])
  const [grownMs, grownSaid] = await quick(E.repeat(4000))
  console.log(`      (a stored word and phrases that grow, a full message of what grows: ${grownMs} ms)`)
  check('stored before the limit, a word and phrases that grow: a full message of what grows is read in no time', [true, true], [grownMs < 500, grownSaid.success])
  // (Those phrases are its words, so they forgave it above: without them, the stored word is read by how it starts)
  await query(`update filters set allowed = '[]', updated_at = now() where id = $1`, [kept.json.filter.id])
  check('…and the stored word still catches as it\'s written', 'WORD_FILTER', (await post(A, E.repeat(4000))).code)
  await http(O.cookie, 'DELETE', `${base}/filters/${kept.json.filter.id}`)
  // A word inside a long link isn't a word: nothing cuts a long stretch into pieces with an edge of their own
  const edge = await filter(O, { name: 'Short word', words: ['ass'] })
  check('a filter word inside a long link\'s word isn\'t found there', true, (await post(A, 'https://university.example.edu/courses/2026/spring/modules/w4/class-notes/index.html?term=spring')).success)
  await http(O.cookie, 'DELETE', `${base}/filters/${edge.json.filter.id}`)

  // ------------------------------------------------------------ heavy readings take turns (0.10.0, S9)
  // One account's allowed rate outran what a server's largest filters take to read, and the instance stopped answering. A
  // heavy reading now takes a turn, a server has four at most in flight, and past that nothing is read and nothing goes.
  {
  const BUSY = 'This server’s filters are busy. Try again in a moment.'
  const large = (k, words) => {
    const list = []
    for (let i = 0, t = 0; i < 1000; i++) { const w = `${'a* '.repeat(32).slice(0, 96).trim()} q${k.toString(36)}${i.toString(36)}`; if (t + w.length > 40000) break; t += w.length; list.push(w) }
    return { name: `Large ${k}`, words: words ?? list, allowed: ['a'], loose: true }
  }
  const made = []
  for (let k = 0; k < 8; k++) made.push((await filter(O, large(k))).json.filter.id)
  const WORD = 'zzbannedzz'
  const last = await filter(O, { name: 'The word', words: [WORD], loose: false })
  const long = (word = '') => `${'a '.repeat(1990)}${word}`
  const stored = async (text) => (await query(`select 1 from messages where content like $1`, [`%${text}%`])).length
  check('(a heavy reading, read to the end)', 'WORD_FILTER', (await post(A, long(WORD))).code)
  // A reading may wait its turn for up to 20 s, longer than the helper's 3 s for an answer, so this burst waits for each
  const slowPost = (text) => s[A.id].timeout(30000).emitWithAck('message:send', { channelId: general, content: text, nonce: crypto.randomUUID() }).catch((e) => ({ timeout: e.message }))
  const burst = await Promise.all(Array.from({ length: 12 }, () => slowPost(long(WORD))))
  const codes = burst.map((b) => b.code)
  const busyOnes = burst.filter((b) => b.code === 'FILTERS_BUSY')
  console.log(`      (twelve at once: ${busyOnes.length} refused as busy; ${codes.join(', ')})`)
  // At least five wait their turn and are refused; none is posted (another refusal, such as the spam or rate limit beside
  // a burst, is still a refusal)
  check('twelve at once: four are read, and the rest are refused as busy', [true, 0], [busyOnes.length >= 5, burst.filter((b) => b.success || !b.code).length])
  check('…in plain words, to try again', BUSY, busyOnes[0]?.error)
  check('…and a refused reading lets nothing through unread', 0, await stored(WORD))
  // A backlog, and everything else that reads, while it stands
  const backlog = async () => {
    const all = Array.from({ length: 6 }, () => post(B, long()))
    await sleep(80)
    return () => Promise.all(all)
  }
  const other = (await http(O.cookie, 'POST', '/api/servers', { name: `Keep other ${T}` })).json
  const otherBase = `/api/servers/${other.server.id}`
  await joinByInvite(O, other.server.id, A)
  await query(`update server_members set joined_at = now() - interval '2 hours' where server_id = $1`, [other.server.id])
  await http(O.cookie, 'POST', `${otherBase}/filters`, { name: 'Everyday', words: ['badword', 'worseword'], loose: true })
  for (const c of [other.defaultChannelId]) await emit(s[A.id], 'channel:join', { channelId: c }).catch(() => {})
  const first = await post(A, 'A short message to come back to')
  const longClean = await post(A, long())
  const page = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'turns', type: 'pages' })).json.channel.id
  const made0 = (await http(O.cookie, 'POST', `/api/channels/${page}/pages`, { title: 'Turns' })).json.page
  const hook = (await http(O.cookie, 'POST', `${base}/channels/${general}/webhooks`, { name: 'Turns' })).json.webhook
  check('(what the rest needs)', [true, true, true, true], [first.success, longClean.success, !!made0, !!hook])

  let done = await backlog()
  const quiet = performance.now()
  const elsewhere = await post(A, 'A sentence in an ordinary server', other.defaultChannelId)
  const elsewhereMs = Math.round(performance.now() - quiet)
  const shortHere = await post(A, 'A short sentence here')
  console.log(`      (with a backlog in another server: an ordinary server's message ${elsewhereMs} ms)`)
  check('a cheap reading elsewhere doesn\'t wait behind a heavy one', [true, true], [elsewhere.success, elsewhereMs < 1000])
  check('…nor one here: a short message under filters that are ready costs little', true, shortHere.success)
  const edit = await http(A.cookie, 'PATCH', `${base}/channels/${general}/messages/${first.messageId}`, { content: long(WORD) })
  check('an edit: refused, by name, and the message stays as it was', [429, 'FILTERS_BUSY', BUSY, 0], [edit.status, edit.json?.code, edit.json?.message, await stored(WORD)])
  const pageSave = await http(O.cookie, 'PUT', `/api/channels/${page}/pages/${made0.id}`, { title: 'Turns', content: long(WORD), baseVersion: made0.version })
  check('a page save: refused, by name, and nothing saved', [429, 'FILTERS_BUSY', 0], [pageSave.status, pageSave.json?.code, (await query(`select 1 from page_versions where content like $1`, [`%${WORD}%`])).length])
  const posted = await fetch(`${BASE}${new URL(hook.url).pathname}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: long(WORD).slice(-1900) }) })
  const postedBody = await posted.json()
  check('a webhook: 429 with when to come back, and nothing posted', [429, '5', 'FILTERS_BUSY', 0], [posted.status, posted.headers.get('retry-after'), postedBody.code, await stored(WORD)])
  const forwarded = await http(A.cookie, 'POST', `/api/messages/${longClean.messageId}/forward`, { to: [general, other.defaultChannelId], note: 'With a note' })
  const byPlace = Object.fromEntries((forwarded.json?.results ?? []).map((r) => [r.channelId, r]))
  check('a forward: refused where it can\'t be read, and each other place still answered', ['FILTERS_BUSY', BUSY, false], [byPlace[general]?.code, byPlace[general]?.error, !!byPlace[other.defaultChannelId]?.error])
  await done()

  // A filter that has to be made ready costs what reading does, so a short message can't go around the turns by being short
  check('(free again)', 'WORD_FILTER', (await post(A, long(WORD))).code)
  done = await backlog()
  await query(`update filters set updated_at = now() where server_id = $1`, [serverId])
  const notReady = await post(A, 'Short, under filters that aren\'t ready')
  check('a short message under large filters that aren\'t ready takes a turn like a long one', 'FILTERS_BUSY', notReady.code)
  await done()

  // A server's backlog is its own: another server's heavy reading has its own turn
  const heavyElsewhere = []
  for (let k = 0; k < 8; k++) heavyElsewhere.push(await http(O.cookie, 'POST', `${otherBase}/filters`, large(k)))
  check('(another server with filters as large)', true, heavyElsewhere.every((r) => r.status === 201))
  check('(made ready)', true, (await post(A, long(), other.defaultChannelId)).success)
  done = await backlog()
  check('a heavy reading in another server isn\'t refused for this server\'s backlog', true, (await post(A, long(), other.defaultChannelId)).success)
  await done()
  check('…and with the backlog gone, nothing stays refused', 'WORD_FILTER', (await post(A, long(WORD))).code)
  await query(`delete from servers where id = $1`, [other.server.id])
  for (const id of [...made, last.json.filter.id]) await http(O.cookie, 'DELETE', `${base}/filters/${id}`)
  }
} finally {
  for (const so of sockets) so.close()
  if (serverId) await query(`delete from servers where name like $1`, [`Keep%${T}`])
  for (const u of users) await deleteAccount(u)
}
await finish()
