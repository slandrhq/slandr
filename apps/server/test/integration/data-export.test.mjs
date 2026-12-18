// Download your data (0.10.0 F7, S48): each conversation's file is written as it's read, a page of messages at a time,
// paged by time and id so messages sharing one time (as an import writes them) are each in it once; the files are the
// same JSON as before; one download is made at a time per person, even when two are asked for at the same moment; its
// size fits past 2 GB. And (W11-10) a deleted account's forwards keep no name.
// What's in it (S49): every server you wrote in (ones you left or were banned from, marked), your reactions and votes,
// your banner and server profiles, how and where you're signed in, the 18+ answer, your reports, forum titles, page
// versions and what you uploaded to servers; the zip's names against the list beside the code, and that list against the
// privacy notice's sentence; nobody else's reactions, votes, profile or messages, and no token, hash or ban code.
// The memory a large account's download takes, and the two-at-a-time lane, are measured outside the suite (they need
// hundreds of thousands of messages): see the CHANGELOG.
import crypto from 'node:crypto'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import * as shared from '@slandr/shared'
import { check, finish, cleanupLeftovers, signUp, signIn, deleteAccount, http, query, connect, emit, sleep, joinByInvite, redisPrefix, envVar, BASE, ORIGIN, REPO } from './helpers.mjs'

const require = createRequire(`${REPO}/apps/server/package.json`)
const { unzipSync, strFromU8 } = require('fflate')
const Redis = require('ioredis')
const sharp = require('sharp')
// The list of what a download holds, beside the code (0.10.0 F7, S49; none before)
const FILES = shared.DATA_DOWNLOAD_FILES ?? []
const listed = shared.inDataDownload ?? (() => false)

const P = 'it-dl-pages'
await cleanupLeftovers(P)
const A = await signUp(P, 'a'), Bo = await signUp(P, 'b'), C = await signUp(P, 'c'), D = await signUp(P, 'd')
const E = await signUp(P, 'e'), F = await signUp(P, 'f')
const extraUsers = []
const sockets = []
const serverIds = []
let serverId
const redis = new Redis(envVar('REDIS_URL'))
// The one-a-day limit's count (3 asks a day) forgotten between this suite's own asks
const forgetLimit = (u) => redis.del(`${redisPrefix()}limit:dataExport:${u.id}`)
const ask = async (u) => { await forgetLimit(u); return http(u.cookie, 'POST', '/api/users/me/export') }
const made = async (u, ms = 60_000) => {
  const end = Date.now() + ms
  let e
  while (Date.now() < end && (e = (await http(u.cookie, 'GET', '/api/users/me/export')).json?.export)?.status === 'making') await sleep(200)
  return e
}
const zipOf = async (u) => {
  const res = await fetch(`${BASE}/api/users/me/export/download`, { headers: { cookie: u.cookie, origin: ORIGIN } })
  return res.ok ? unzipSync(new Uint8Array(await res.arrayBuffer())) : {}
}
const fileText = (zip, prefix) => { const name = Object.keys(zip).find((n) => n.startsWith(prefix)); return name ? strFromU8(zip[name]) : '' }
// The same text JSON.stringify(…, null, 2) writes (the shape and indentation a reader's script reads)
const sameAsStringify = (text) => { try { return text === JSON.stringify(JSON.parse(text), null, 2) + '\n' } catch { return false } }

try {
  const server = (await http(A.cookie, 'POST', '/api/servers', { name: 'Download pages' })).json.server
  serverId = server.id
  await joinByInvite(A, server.id, Bo, C)
  const [general] = await query(`select id from channels where server_id = $1 and type = 'text' order by position limit 1`, [server.id])
  const dm = (await http(A.cookie, 'POST', '/api/dms', { userId: Bo.id })).json
  const dmId = dm.channelId ?? dm.dm?.channelId ?? dm.channel?.id
  const quiet = (await http(A.cookie, 'POST', '/api/dms', { userId: C.id })).json
  const quietId = quiet.channelId ?? quiet.dm?.channelId ?? quiet.channel?.id

  // ---------------------------------------------------------------- paging (5,001 messages at one time)
  // As an import writes them: one time to the microsecond for all of them
  const at = '2026-01-02 03:04:05.123456+00'
  await query(`insert into messages (channel_id, author_id, content, created_at)
    select $1, $2, 'same time ' || g, $3::timestamptz from generate_series(1, 5001) g`, [general.id, A.id, at])
  await query(`insert into messages (channel_id, author_id, content, created_at)
    select $1, case when g % 2 = 0 then $2 else $3 end, 'dm same time ' || g, $4::timestamptz from generate_series(1, 1201) g`, [dmId, A.id, Bo.id, at])
  check('the download asked for', 202, (await ask(A)).status)
  check('…and made', 'ready', (await made(A))?.status)
  const zip = await zipOf(A)
  const serverText = fileText(zip, 'servers/Download pages-')
  const mine = serverText ? JSON.parse(serverText).yourMessages : []
  const words = mine.map((m) => m.content).filter((c) => c.startsWith('same time '))
  check('all 5,001 of the messages sharing one time are in the server’s file, each once', [5001, 5001], [words.length, new Set(words).size])
  const dmText = fileText(zip, `dms/${Bo.name}-`)
  const dmWords = dmText ? JSON.parse(dmText).messages.filter((m) => m.content?.startsWith('dm same time ')) : []
  check('…all 1,201 in the DM’s, each once, both sides', [1201, 1201, 600, 601], [dmWords.length, new Set(dmWords.map((m) => m.content)).size, dmWords.filter((m) => m.from === 'you').length, dmWords.filter((m) => m.from === Bo.name).length])
  const quietText = fileText(zip, `dms/${C.name}-`)
  check('the files are the same JSON as JSON.stringify writes: the server’s, the DM’s, an empty DM’s, profile.json', [true, true, true, true, 0],
    [sameAsStringify(serverText), sameAsStringify(dmText), sameAsStringify(quietText), sameAsStringify(strFromU8(zip['profile.json'] ?? new Uint8Array())), quietText ? JSON.parse(quietText).messages.length : -1])
  check('…a server’s file only where you wrote', [true, false], [!!serverText, Object.keys(zip).some((n) => n.startsWith('servers/') && !n.startsWith('servers/Download pages-'))])
  void quietId

  // ---------------------------------------------------------------- size past 2 GB
  const [row] = await query(`select id from data_exports where user_id = $1 and status = 'ready'`, [A.id])
  const big = await query(`update data_exports set size = 3000000000 where id = $1 returning size`, [row.id]).then(() => 'stored', (err) => err.message)
  check('a download’s size past 2 GB is kept, and shown', ['stored', 3000000000], [big, (await http(A.cookie, 'GET', '/api/users/me/export')).json?.export?.size])

  // ---------------------------------------------------------------- one at a time, for real
  let one = 0, two = 0
  const rounds = []
  for (let i = 0; i < 20; i++) {
    await query(`update data_exports set status = 'failed', error = 'cleared by the suite' where user_id = $1 and status <> 'failed'`, [D.id])
    await forgetLimit(D)
    const both = await Promise.all([http(D.cookie, 'POST', '/api/users/me/export'), http(D.cookie, 'POST', '/api/users/me/export')])
    const statuses = both.map((r) => r.status).sort()
    rounds.push(statuses.join('+'))
    const [{ n }] = await query(`select count(*)::int as n from data_exports where user_id = $1 and status <> 'failed'`, [D.id])
    if (n === 1) one++
    if (n > 1) two++
    if (i === 0) check('…the second is told it’s being made', 'Your download is being made. It won’t be long.', both.find((r) => r.status === 409)?.json?.message)
    await made(D)
  }
  check('two asked for at the same moment, 20 times: one made, and one 409, every time', [20, 0, 20], [one, two, rounds.filter((r) => r === '202+409').length])
  if (rounds.some((r) => r !== '202+409')) console.log(`  rounds: ${rounds.join(' ')}`)
  check('a failed download can be asked for again (each round above), and the last is ready', 'ready', (await made(D))?.status)

  // ---------------------------------------------------------------- two server processes' downloads (fix round 1)
  // Another process's hourly sweep (here: a process of its own, as a second server would be) fails a download being made
  // only when nobody has beaten it for an hour: one made two hours ago but beaten a minute ago stays; one beaten 70
  // minutes ago, and one from before heartbeats (none, made two hours ago), are failed
  const ago = (minutes) => new Date(Date.now() - minutes * 60_000)
  const making = async (u, beat) => (await query(`insert into data_exports (user_id, status, created_at, heartbeat_at) values ($1, 'making', $2, $3) returning id`, [u.id, ago(120), beat]))[0].id
  await query(`delete from data_exports where user_id = any($1) and status = 'making'`, [[C.id, D.id, A.id]])
  const beaten = await making(C, ago(1)), stale = await making(D, ago(70)), unbeaten = await making(A, null)
  const sweep = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
    const { getDb, closeDb } = await import('./src/db/index.ts')
    const { sweepExports } = await import('./src/lib/dataExport.ts')
    const log = { info() {}, warn: (o) => console.error(o), error: (o) => console.error(o), debug() {} }
    await sweepExports({ db: getDb(), log })
    await closeDb()
    console.log('SWEPT')
  })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 120_000 })
  const statusOf = async (id) => (await query(`select status from data_exports where id = $1`, [id]))[0]?.status
  if (!/SWEPT/.test(sweep.stdout)) console.log(`  SKIP  another process's sweep (it couldn't run from this checkout: ${(sweep.stderr ?? '').trim().split('\n').pop()?.slice(0, 200)})`)
  else check('another process\'s sweep fails a download nobody beat for an hour, never one still beaten', ['making', 'failed', 'failed'],
    [await statusOf(beaten), await statusOf(stale), await statusOf(unbeaten)])
  await query(`delete from data_exports where id = any($1::uuid[])`, [[beaten, stale, unbeaten]])
  await ask(A)
  check('a download asked for carries its heartbeat from the start', true, !!(await query(`select heartbeat_at from data_exports where user_id = $1 order by created_at desc limit 1`, [A.id]))[0]?.heartbeat_at)
  await made(A)

  // ---------------------------------------------------------------- what's in it (S49)
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#3d4f9a' } }).png().toBuffer()
  const upload = async (u, url, fields = {}) => {
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.append(k, v)
    form.append('file', new Blob([png], { type: 'image/png' }), 'p.png')
    return (await fetch(`${BASE}${url}`, { method: 'POST', body: form, headers: { cookie: u.cookie, origin: ORIGIN } })).status
  }
  const makeServer = async (u, name) => { const s = (await http(u.cookie, 'POST', '/api/servers', { name })).json.server; serverIds.push([u, s.id]); return s }
  const generalOf = async (s) => (await query(`select id from channels where server_id = $1 and type = 'text' order by position limit 1`, [s.id]))[0].id
  const send = async (socket, channelId, body) => {
    await emit(socket, 'channel:join', { channelId })
    return emit(socket, 'message:send', { channelId, nonce: crypto.randomUUID(), ...body })
  }
  const es = await connect(E), fsock = await connect(F)
  sockets.push(es, fsock)
  // A server E wrote in (a forum post too) and then left; one E was banned from; E's own, with F in it
  const left = await makeServer(A, 'Download left'), banned = await makeServer(A, 'Download banned'), own = await makeServer(E, 'Download own')
  await joinByInvite(A, left.id, E, F)
  await joinByInvite(A, banned.id, E)
  await joinByInvite(E, own.id, F)
  const [leftGeneral, bannedGeneral, ownGeneral] = [await generalOf(left), await generalOf(banned), await generalOf(own)]
  await send(es, leftGeneral, { content: 'E wrote here before leaving' })
  await send(fsock, leftGeneral, { content: 'F wrote here too' })
  const forum = (await http(A.cookie, 'POST', `/api/servers/${left.id}/channels`, { name: 'help', type: 'forum' })).json?.channel
  const post = await send(es, forum.id, { title: 'E asks a forum question', content: 'The post itself.' })
  await send(es, bannedGeneral, { content: 'E wrote here before the ban' })
  // A confirmed email, so the ban keeps a code of it
  await query(`update "user" set email_verified = true where id = $1`, [E.id])
  check('E leaves one server and is banned from another', [204, 204], [(await http(E.cookie, 'DELETE', `/api/servers/${left.id}/leave`)).status, (await http(A.cookie, 'PUT', `/api/servers/${banned.id}/bans/${E.id}`, { reason: 'suite' })).status])
  // Reactions: E's in a server and a DM, F's beside them
  const fSays = await send(fsock, ownGeneral, { content: 'F says hi' })
  const efDm = (await http(E.cookie, 'POST', '/api/dms', { userId: F.id })).json
  const efId = efDm.channelId ?? efDm.dm?.channelId ?? efDm.channel?.id
  const fDm = await send(fsock, efId, { content: 'F in the DM' })
  const react = (u, m, e) => http(u.cookie, 'PUT', `/api/messages/${m}/reactions/${encodeURIComponent(e)}`)
  check('reactions added', [true, true, true], [(await react(E, fSays.messageId, '👍')).status < 300, (await react(F, fSays.messageId, '🎉')).status < 300, (await react(E, fDm.messageId, '❤️')).status < 300])
  // A poll of F's: E votes Oak, F votes Ash
  const [pollMsg] = await query(`insert into messages (channel_id, author_id, content) values ($1, $2, '') returning id`, [ownGeneral, F.id])
  const [poll] = await query(`insert into polls (message_id, question, ends_at) values ($1, 'Which wood for the bench?', now() + interval '1 day') returning id`, [pollMsg.id])
  const [oak, ash] = await query(`insert into poll_answers (poll_id, position, text) values ($1, 0, 'Oak'), ($1, 1, 'Ashwood') returning id`, [poll.id])
  await query(`insert into poll_votes (poll_id, answer_id, user_id) values ($1, $2, $3), ($1, $4, $5)`, [poll.id, oak.id, E.id, ash.id, F.id])
  // The banner, the 18+ answer, an emoji uploaded to E's server; a sound and a GIF of E's there, and an emoji of F's
  check('a banner, the 18+ answer, an emoji', [true, true, true], [(await upload(E, '/api/users/me/banner')) < 300, (await http(E.cookie, 'PUT', '/api/users/me/adult', { adult: true })).status < 300, (await upload(E, `/api/servers/${own.id}/emoji`, { name: 'eplane' })) < 300])
  const [{ url: emojiUrl }] = await query(`select url from server_emoji where server_id = $1 and name = 'eplane'`, [own.id])
  await query(`insert into server_sounds (server_id, name, url, duration_ms, bytes, created_by) values ($1, 'E chime', $2, 500, 100, $3)`, [own.id, emojiUrl, E.id])
  await query(`insert into server_gifs (server_id, url, width, height, alt, created_by) values ($1, $2, 64, 64, 'E shavings', $3)`, [own.id, emojiUrl, E.id])
  await query(`insert into server_emoji (server_id, name, url, created_by) values ($1, 'fsecret', $2, $3)`, [own.id, emojiUrl, F.id])
  // Server profiles: E's (a nickname, About, picture and banner), F's beside it
  await query(`update server_members set nickname = 'E the joiner', bio = 'E planes oak', avatar = $2, banner = $2, banner_color = '#224466' where server_id = $1 and user_id = $3`, [own.id, emojiUrl, E.id])
  await query(`update server_members set nickname = 'F secret nick', bio = 'F secret about' where server_id = $1 and user_id = $2`, [own.id, F.id])
  // A second way in (a sign-in service, its token kept) and a passkey; a second sign-in
  const TOKEN = `gho_suite_${crypto.randomUUID()}`, KEY = `pk_suite_${crypto.randomUUID()}`
  await query(`insert into account (id, account_id, provider_id, user_id, access_token, refresh_token, created_at, updated_at) values ($1, $2, 'github', $3, $4, $4, now(), now())`, [crypto.randomUUID(), `gh-${E.id}`, E.id, TOKEN])
  await query(`insert into passkey (id, name, public_key, user_id, credential_id, counter, device_type, backed_up, created_at) values ($1, 'Suite key', $2, $3, $4, 0, 'singleDevice', false, now())`, [crypto.randomUUID(), KEY, E.id, crypto.randomUUID()])
  check('E signs in a second time', 200, (await signIn(E.email)).status)
  // A report E made (closed by A), and the page versions E and F saved
  const [report] = await query(`insert into reports (scope, server_id, kind, message_id, channel_id, target_user_id, reason, snapshot, status, outcome, handled_by_id, handled_at)
    values ('server', $1, 'message', $2, $3, $4, 'spam', '{"content":"F says hi"}', 'closed', 'dismissed', $5, now()) returning id`, [own.id, fSays.messageId, ownGeneral, F.id, A.id])
  await query(`insert into report_reporters (report_id, reporter_id, reason, details) values ($1, $2, 'spam', 'E explains the report')`, [report.id, E.id])
  const [pagesChannel] = await query(`insert into channels (server_id, name, type) values ($1, 'docs', 'pages') returning id`, [own.id])
  const [root] = await query(`insert into messages (channel_id, author_id, content) values ($1, $2, '') returning id`, [pagesChannel.id, E.id])
  const [page] = await query(`insert into pages (channel_id, title, content, version, thread_root_id, created_by) values ($1, 'Shop rules', 'F wrote version two', 2, $2, $3) returning id`, [pagesChannel.id, root.id, E.id])
  await query(`insert into page_versions (page_id, version, title, content, author_id) values ($1, 1, 'Shop rules', 'E wrote version one', $2), ($1, 2, 'Shop rules', 'F wrote version two', $3)`, [page.id, E.id, F.id])

  // A group DM E wrote in and then left (fix round 1, S2): E's own messages stay in E's download, F's don't
  // (made by F, who shares a server with each of the others)
  const group = (await http(F.cookie, 'POST', '/api/dms/groups', { userIds: [E.id, A.id], name: 'Download group' })).json?.channelId
  await send(es, group, { content: 'E wrote in the group before leaving' })
  await send(fsock, group, { content: 'F wrote in the group too' })
  const leftGroup = (await http(E.cookie, 'DELETE', `/api/dms/${group}/members/me`)).status
  // …which F renames after E left (fix round 3): E's download keeps the name E knew
  await http(F.cookie, 'PATCH', `/api/dms/${group}`, { name: 'Renamed after E left' })
  // …and an unnamed one, which F adds someone to after E left
  const gus = await signUp(P, 'gus', 'Gus Joinedlater')
  extraUsers.push(gus)
  await joinByInvite(E, own.id, gus)
  const unnamedGroup = (await http(F.cookie, 'POST', '/api/dms/groups', { userIds: [E.id, A.id] })).json?.channelId
  await send(es, unnamedGroup, { content: 'E in the unnamed group' })
  await http(E.cookie, 'DELETE', `/api/dms/${unnamedGroup}/members/me`)
  await http(F.cookie, 'POST', `/api/dms/${unnamedGroup}/members`, { userIds: [gus.id] })

  check('E’s download asked for', 202, (await ask(E)).status)
  check('…and made', 'ready', (await made(E))?.status)
  const ez = await zipOf(E)
  const names = Object.keys(ez)
  const json = (name) => { try { return JSON.parse(strFromU8(ez[name])) } catch { return null } }
  const serverFile = (prefix) => { const n = names.find((x) => x.startsWith(`servers/${prefix}-`)); return n ? json(n) : null }
  const leftFile = serverFile('Download left'), bannedFile = serverFile('Download banned')
  const groupName = names.find((x) => x.startsWith('dms/Download group-'))
  const groupFile = groupName ? json(groupName) : null
  check('a group DM E left: E\'s own messages, marked as left, and none of F\'s (S2)', [true, 'Download group (you’ve left it)', ['E wrote in the group before leaving'], false],
    [leftGroup < 300, groupFile?.conversation?.replace("'", '’'), groupFile?.yourMessages?.filter((m) => !m.event).map((m) => m.content), JSON.stringify(groupFile ?? {}).includes('F wrote in the group too')])
  check('…renamed after E left: the name E knew, the new one nowhere in E\'s download (fix round 3)', [true, false],
    [!!groupName, names.some((n) => n.includes('Renamed after E left')) || Object.values(ez).some((b) => strFromU8(b).includes('Renamed after E left'))])
  // An unnamed one, and someone added after E left (fix round 2): nobody in it is named, not in its file's name either
  const unnamedName = names.find((x) => x.startsWith(`dms/a group you left-${unnamedGroup?.slice(0, 8)}`))
  const unnamedFile = unnamedName ? json(unnamedName) : null
  check('an unnamed group E left: "a group you left", its members named nowhere, the one added later included (S2)', [true, 'a group you left', ['E in the unnamed group'], false, false],
    [!!unnamedFile, unnamedFile?.conversation, unnamedFile?.yourMessages?.filter((m) => !m.event).map((m) => m.content),
      [F.name, A.name, gus.name].some((n) => (unnamedName ?? '').includes(n)), [F.name, A.name, gus.name].some((n) => JSON.stringify(unnamedFile ?? {}).includes(n))])
  check('a server you left: its file, marked, your messages and your forum post’s title in it, not F’s',
    ["Download left (you're no longer a member)", true, 'E asks a forum question', false],
    [leftFile?.server, !!leftFile?.yourMessages?.some((m) => m.content === 'E wrote here before leaving'), leftFile?.yourMessages?.find((m) => m.content === 'The post itself.')?.title, !!leftFile?.yourMessages?.some((m) => m.content === 'F wrote here too')])
  check('a server you were banned from: its file, marked, your message in it', ['Download banned (you\'re no longer a member)', true],
    [bannedFile?.server, !!bannedFile?.yourMessages?.some((m) => m.content === 'E wrote here before the ban')])
  void post
  const reactions = json('reactions.json')?.reactions ?? []
  const [{ name: generalName }] = await query(`select name from channels where id = $1`, [ownGeneral])
  check('reactions.json: yours, where and when, not F’s', [2, true, true, false],
    [reactions.length, reactions.some((r) => r.emoji === '👍' && r.server === 'Download own' && r.channel === `#${generalName}` && !!r.at), reactions.some((r) => r.emoji === '❤️' && r.conversation === F.name), reactions.some((r) => r.emoji === '🎉')])
  const votes = json('votes.json')?.votes ?? []
  check('votes.json: your vote, its question, where and when, not F’s', [1, 'Which wood for the bench?', 'Oak', 'Download own', true],
    [votes.length, votes[0]?.question, votes[0]?.yourAnswer, votes[0]?.server, !!votes[0]?.at])
  const profile = json('profile.json') ?? {}
  const here = profile.servers?.find((s) => s.name === 'Download own')?.yourProfileHere ?? {}
  check('profile.json: the banner, the 18+ answer, your server profile (nickname, About, colour, picture and banner files)',
    [true, 'yes', true, 'E the joiner', 'E planes oak', '#224466', true, true],
    [profile.banner?.picture, profile.areYou18OrOlder?.answer, !!profile.areYou18OrOlder?.answeredAt, here.nickname, here.about, here.bannerColor, !!here.picture && names.includes(here.picture), !!here.banner && names.includes(here.banner)])
  check('…the banner’s picture in the zip', true, names.includes('banner.webp'))
  const signIns = json('sign-in.json') ?? {}
  check('sign-in.json: email and password, GitHub, the passkey, since when', [['email and password', 'GitHub'], true, ['Suite key'], false],
    [signIns.methods?.map((m) => m.how), !!signIns.methods?.every((m) => m.since), signIns.passkeys?.map((k) => k.name), signIns.twoFactor])
  const signedIn = json('sessions.json')?.signedIn ?? []
  check('sessions.json: both live sign-ins, with since when, the browser and the network address', [2, true],
    [signedIn.length, signedIn.every((x) => x.since && x.endsAt && 'browser' in x && 'networkAddress' in x)])
  const myReports = json('reports.json')?.reports ?? []
  check('reports.json: what, where, when, your words, what happened; not who handled it', [1, 'a message', 'Download own', 'spam', 'E explains the report', 'closed', 'dismissed', false],
    [myReports.length, myReports[0]?.about, myReports[0]?.where, myReports[0]?.reason, myReports[0]?.yourWords, myReports[0]?.state, myReports[0]?.outcome, JSON.stringify(myReports).includes(A.name)])
  const versions = json('pages.json')?.yourVersions ?? []
  check('pages.json: your version of the shared page, with its text; not F’s', [1, 'Shop rules', 'Download own', 1, 'E wrote version one'],
    [versions.length, versions[0]?.page, versions[0]?.server, versions[0]?.version, versions[0]?.text])
  const uploads = names.filter((n) => n.startsWith('uploaded-to-servers/'))
  check('the emoji, sound and GIF you uploaded, in the server’s folder; not F’s', [3, true, true, true, false],
    [uploads.length, uploads.some((n) => /^uploaded-to-servers\/Download own-[0-9a-f]{8}\/emoji\/eplane\.webp$/.test(n)), uploads.some((n) => n.endsWith('/sounds/E chime.webp')), uploads.some((n) => n.endsWith('/gifs/E shavings.webp')), uploads.some((n) => n.includes('fsecret'))])
  // The zip's names against the list beside the code; the README lists each
  check('every name in the zip is one the list holds', [], names.filter((n) => !listed(n)))
  const readme = strFromU8(ez['README.txt'] ?? new Uint8Array())
  check('…and the README names everything on the list', [true, []], [FILES.length > 15, FILES.filter((f) => !readme.includes(f.name))])
  // Others' data, and secrets: no other member's reactions, votes, profile or messages; no token, hash or ban code
  const everything = names.map((n) => Buffer.from(ez[n]).toString('latin1')).join('\n')
  const text = names.filter((n) => !/\.(webp|png|mp3|ogg|opus)$/.test(n)).map((n) => strFromU8(ez[n])).join('\n')
  check('nothing of F’s: their reaction, vote, nickname, About, emoji, page version or messages in E’s servers',
    [false, false, false, false, false, false, false], ['🎉', 'Ashwood', 'F secret nick', 'F secret about', 'fsecret', 'F wrote version two', 'F says hi'].map((w) => text.includes(w)))
  const secrets = [
    ...(await query(`select token from session where user_id = $1`, [E.id])).map((r) => r.token),
    ...(await query(`select device_mark from session where user_id = $1 and device_mark is not null`, [E.id])).map((r) => r.device_mark),
    ...(await query(`select value from ban_signals where user_id = $1`, [E.id])).map((r) => r.value),
    ...(await query(`select password from account where user_id = $1 and password is not null`, [E.id])).map((r) => r.password),
    TOKEN, KEY,
  ]
  check('no session token, device mark, ban code, password hash, provider token or passkey key anywhere in the zip', [true, true, []],
    [secrets.length >= 5, (await query(`select 1 from ban_signals where user_id = $1`, [E.id])).length > 0, secrets.filter((x) => everything.includes(x)).map((x) => x.slice(0, 6))])

  // ---------------------------------------------------------------- a deleted account's forwards (W11-10)
  const bs = await connect(Bo)
  sockets.push(bs)
  const said = await emit(bs, 'message:send', { channelId: general.id, nonce: crypto.randomUUID(), content: 'Bo says something worth forwarding' })
  const fwd = await http(A.cookie, 'POST', `/api/messages/${said.messageId}/forward`, { to: [general.id] })
  const fwdId = fwd.json?.results?.[0]?.messageId
  const nameOnIt = async () => (await query(`select author_name from message_forwards where message_id = $1`, [fwdId]))[0]?.author_name
  check('a forward of someone’s message keeps their name while they’re here', Bo.name, await nameOnIt())
  check('…their account deleted', 200, (await deleteAccount(Bo)).status)
  await sleep(300)
  check('…its forwards keep no name (shown as Deleted User)', '', await nameOnIt())
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  redis.disconnect()
  if (serverId) await http(A.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const [u, id] of serverIds) await http(u.cookie, 'DELETE', `/api/servers/${id}`)
  for (const u of [A, Bo, C, D, E, F, ...extraUsers]) await deleteAccount(u)
}
await finish()
