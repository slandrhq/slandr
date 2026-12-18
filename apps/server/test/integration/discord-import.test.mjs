// 0.9.10: moving in from Discord. Create a server → Import from Discord:
// the owner's bot token is tried against Discord (a stand-in on this
// machine here: DISCORD_TEST_ENDPOINTS), the server it sees is described,
// and on confirmation its channels, roles and emoji become a new server
// with Discord's ids kept on them. Since 0.9.11 a forum comes as a forum
// with its tags, a stage as a stage, and the soundboard's sounds and the
// events still to come are read too. Messages never come.
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, setRank, sleep, BASE, ORIGIN, REPO } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const P = 'it-discord'
await cleanupLeftovers(P)
const users = [], made = []

// ---------------------------------------------------------------- a stand-in for Discord
const PORT = 4457
const TOKEN = `test:${PORT}:ok`
const VIEW = 1n << 10n, SEND = 1n << 11n, ATTACH = 1n << 15n, STREAM = 1n << 9n, HISTORY = 1n << 16n, REACT = 1n << 6n, EVENTS = 1n << 33n, PRIORITY = 1n << 8n, MUTE = 1n << 22n, MOVE = 1n << 24n
const GUILD = {
  id: '100', name: 'Kestrel Makers', icon: 'abc123', description: 'The neighbourhood’s makerspace.', approximate_member_count: 352,
  roles: [
    { id: '100', name: '@everyone', color: 0, position: 0, permissions: String(VIEW | SEND | HISTORY | REACT), managed: false, mentionable: false },
    { id: '201', name: 'Woodshop', color: 0xc2410c, position: 2, permissions: String(VIEW | SEND | ATTACH | STREAM | EVENTS | PRIORITY), managed: false, mentionable: true },
    { id: '202', name: 'Metal', color: 0x12795a, position: 1, permissions: String(VIEW | SEND | MUTE | MOVE), managed: false, mentionable: false },
    { id: '203', name: 'MEE6', color: 0, position: 3, permissions: String(VIEW), managed: true, mentionable: false },
    // A role of its own named as Slandr's base role is shown (0.9.19): it comes as "Members (Discord)"
    { id: '204', name: 'Members', color: 0x3b82f6, position: 1, permissions: String(VIEW | SEND | ATTACH), managed: false, mentionable: true },
    // An ordinary role named as Slandr's old seeded one, in its colour (0.9.21): it stays this server's own, unmarked
    { id: '205', name: 'Moderator', color: 0x2f7d70, position: 4, permissions: String(VIEW | SEND), managed: false, mentionable: false },
  ],
  emojis: [
    { id: '301', name: 'saw', animated: false, available: true, managed: false },
    { id: '302', name: 'spin', animated: true, available: true, managed: false },
    { id: '303', name: 'gone', animated: false, available: false, managed: false },
  ],
}
const CHANNELS = [
  { id: '401', type: 4, name: 'Shop', position: 0, permission_overwrites: [] },
  { id: '402', type: 0, name: 'general', topic: 'Day to day', position: 0, parent_id: '401', rate_limit_per_user: 0, permission_overwrites: [] },
  { id: '403', type: 5, name: 'announcements', position: 1, parent_id: '401', permission_overwrites: [] },
  { id: '404', type: 15, name: 'showcase', topic: 'Show what you made. One project a post.', position: 2, parent_id: '401', rate_limit_per_user: 60, flags: 1 << 4, default_sort_order: 1, permission_overwrites: [],
    available_tags: [{ id: '601', name: 'Wood', moderated: false, emoji_id: null, emoji_name: '🪵' }, { id: '602', name: 'Featured', moderated: true, emoji_id: '301', emoji_name: 'saw' }, { id: '603', name: '  ', moderated: false }] },
  { id: '408', type: 16, name: 'gallery', position: 6, parent_id: '401', permission_overwrites: [] },
  { id: '405', type: 13, name: 'town-hall', position: 3, parent_id: '401', permission_overwrites: [{ id: '202', type: 0, allow: String(MUTE | MOVE), deny: '0' }] },
  { id: '406', type: 2, name: 'bench-call', position: 4, parent_id: '401', user_limit: 5, permission_overwrites: [] },
  { id: '407', type: 0, name: 'stewards', topic: 'Keys and codes', position: 5, parent_id: null, rate_limit_per_user: 30, nsfw: false,
    permission_overwrites: [{ id: '100', type: 0, allow: '0', deny: String(VIEW) }, { id: '201', type: 0, allow: String(VIEW), deny: '0' }, { id: '999', type: 1, allow: String(VIEW), deny: '0' }] },
]
const soon = (days) => new Date(Date.now() + days * 86_400_000).toISOString()
const SOUNDS = { items: [{ sound_id: '701', name: 'Airhorn', volume: 1, available: true }, { sound_id: '702', name: 'A name far longer than a button holds', volume: 1, available: true }, { sound_id: '703', name: 'Gone', available: false }, { sound_id: '704', name: 'Not audio', available: true }] }
const COMING = [
  { id: '801', name: 'October shop meeting', description: 'Budget and the new lathe.', scheduled_start_time: soon(3), scheduled_end_time: null, status: 1, entity_type: 1, channel_id: '405', entity_metadata: null },
  { id: '802', name: 'Glue-up night', description: null, scheduled_start_time: soon(5), scheduled_end_time: soon(5.1), status: 1, entity_type: 2, channel_id: '406', recurrence_rule: { frequency: 2, interval: 1 } },
  { id: '803', name: 'Lumber yard run', description: 'Meet at the gate.', scheduled_start_time: soon(9), scheduled_end_time: soon(9.2), status: 1, entity_type: 3, channel_id: null, entity_metadata: { location: 'Kestrel Timber, bay 4' } },
  { id: '804', name: 'Last month’s meeting', scheduled_start_time: soon(-30), scheduled_end_time: soon(-29.9), status: 3, entity_type: 3, channel_id: null, entity_metadata: { location: 'The shop' } },
  { id: '805', name: 'In a channel that stays behind', scheduled_start_time: soon(4), status: 1, entity_type: 2, channel_id: '999', entity_metadata: null },
]
// A half-second tone as a 16-bit WAV would be refused by Discord, but the importer reads whatever the CDN hands it: an MP3 here, as Discord stores
const mp3 = (seconds) => { const frame = Buffer.alloc(417); frame.set([0xff, 0xfb, 0x90, 0x00]); return Buffer.concat(Array.from({ length: Math.ceil(seconds * 44100 / 1152) }, () => frame)) }
const mock = { guilds: [GUILD], throttled: false, calls: [], extras: true, slowCdn: 0 }
const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#2f6f5e' } }).png().toBuffer()
// A 1×1 GIF of two frames, so it's animated.
const gif = Buffer.concat([
  Buffer.from('GIF89a', 'ascii'), Buffer.from([1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff]),
  Buffer.from([0x21, 0xff, 0x0b]), Buffer.from('NETSCAPE2.0', 'ascii'), Buffer.from([3, 1, 0, 0, 0]),
  ...[0, 1].map(() => Buffer.from([0x21, 0xf9, 4, 0, 0x0a, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0])),
  Buffer.from([0x3b]),
])
const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)
  mock.calls.push(url.pathname)
  // A slow CDN (0.9.19), so the import's first step can be watched moving
  if (url.pathname.startsWith('/cdn/') && mock.slowCdn) await sleep(mock.slowCdn)
  const json = (body, status = 200, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)) }
  if (url.pathname.startsWith('/cdn/')) {
    if (url.pathname === '/cdn/icons/100/abc123.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(png) }
    if (url.pathname === '/cdn/emojis/301.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(png) }
    if (url.pathname === '/cdn/emojis/302.gif') { res.writeHead(200, { 'content-type': 'image/gif' }); return res.end(gif) }
    // Discord's longest sound is 5.2 seconds: it has to fit here
    if (url.pathname === '/cdn/soundboard-sounds/701') { res.writeHead(200, { 'content-type': 'audio/mpeg' }); return res.end(mp3(5.2)) }
    if (url.pathname === '/cdn/soundboard-sounds/702') { res.writeHead(200, { 'content-type': 'audio/mpeg' }); return res.end(mp3(1)) }
    if (url.pathname === '/cdn/soundboard-sounds/704') { res.writeHead(200, { 'content-type': 'audio/mpeg' }); return res.end(png) }
    res.writeHead(404); return res.end()
  }
  if (req.headers.authorization !== `Bot ${TOKEN}`) return json({ message: '401: Unauthorized', code: 0 }, 401)
  if (url.pathname === '/api/users/@me/guilds') return json(mock.guilds.map((g) => ({ id: g.id, name: g.name, icon: g.icon, owner: true, permissions: '8' })))
  const m = /^\/api\/guilds\/(\d+)(\/[\w-]+)?$/.exec(url.pathname)
  if (!m) return json({ message: '404: Not Found', code: 0 }, 404)
  const guild = mock.guilds.find((g) => g.id === m[1])
  if (!guild) return json({ message: 'Unknown Guild', code: 10004 }, 404)
  if (!m[2]) {
    // Discord's rate limit, once: the client waits and asks again.
    if (!mock.throttled) { mock.throttled = true; return json({ message: 'You are being rate limited.', retry_after: 0.3, global: false }, 429) }
    return json(guild, 200, { 'x-ratelimit-remaining': '4', 'x-ratelimit-reset-after': '1' })
  }
  if (m[2] === '/channels') return json(guild.id === '100' ? CHANNELS : [])
  // What a bot without the permission gets: the import goes on without them
  if (m[2] === '/soundboard-sounds') return mock.extras && guild.id === '100' ? json(SOUNDS) : json({ message: 'Missing Permissions', code: 50013 }, 403)
  if (m[2] === '/scheduled-events') return mock.extras && guild.id === '100' ? json(COMING) : json({ message: 'Missing Permissions', code: 50013 }, 403)
  if (m[2] === '/webhooks') return json([{ name: 'GitHub', type: 1 }, { name: 'Shop status', type: 1 }])
  if (m[2] === '/integrations') return json([{ name: 'MEE6', type: 'discord', application: { name: 'MEE6' } }, { name: 'Dyno', type: 'discord', application: { name: 'Dyno' } }])
  return json({ message: '404: Not Found', code: 0 }, 404)
})
await new Promise((r) => server.listen(PORT, r))

const settled = async (cookie, ms = 30_000) => {
  const until = Date.now() + ms
  for (;;) {
    const job = (await http(cookie, 'GET', '/api/server-imports')).json.import
    if (!job || job.status !== 'working' || Date.now() > until) return job
    await sleep(300)
  }
}

try {
  const I = await signUp(P, 'i', 'Imo Importer')
  users.push(I)
  check('looking at Discord takes the Import servers permission', [403, 'NOT_ALLOWED'], await http(I.cookie, 'POST', '/api/server-imports/discord', { token: TOKEN }).then((r) => [r.status, r.json?.code]))
  await setRank(I.id, 'admin')
  check('no Discord sign-in set up: no add-the-bot link to offer', null, (await http(I.cookie, 'GET', '/api/server-imports')).json.discord.botInvite)
  check('not a token', 400, (await http(I.cookie, 'POST', '/api/server-imports/discord', { token: 'nope' })).status)
  const wrong = await http(I.cookie, 'POST', '/api/server-imports/discord', { token: `test:${PORT}:wrong` })
  check('a token Discord refuses says so', [400, true], [wrong.status, /doesn’t accept that bot token/.test(wrong.json?.message ?? '')])
  mock.guilds = []
  const none = await http(I.cookie, 'POST', '/api/server-imports/discord', { token: TOKEN })
  check('a bot in no server yet', [400, true], [none.status, /isn’t in any Discord server/.test(none.json?.message ?? '')])
  mock.guilds = [GUILD, { ...GUILD, id: '500', name: 'Other Place', roles: [], emojis: [] }]
  const two = await http(I.cookie, 'POST', '/api/server-imports/discord', { token: TOKEN })
  check('in two servers: the bot’s servers are listed to choose from', [200, ['Kestrel Makers', 'Other Place']], [two.status, two.json?.guilds?.map((g) => g.name)])
  check('…and one the bot isn’t in is refused', 400, (await http(I.cookie, 'POST', '/api/server-imports/discord', { token: TOKEN, guildId: '777' })).status)

  // ------------------------------------------------------------ looked at, then imported
  const looked = await http(I.cookie, 'POST', '/api/server-imports/discord', { token: TOKEN, guildId: '100' })
  const pv = looked.json?.import?.preview
  check('the server as the bot sees it: counts of what the import makes, the stage and the forums among the channels (0.9.11)', [201, 'uploaded', 'discord', 'Kestrel Makers', 8, 5, 2, 0],
    [looked.status, looked.json?.import?.status, looked.json?.import?.source, pv?.name, pv?.channels, pv?.roles, pv?.emoji, pv?.messages])
  check('…with what the counts don’t say: members, since when, stages and forums', ['100', 352, 1, 2, true], [pv?.discord?.guildId, pv?.discord?.members, pv?.discord?.stages, pv?.discord?.forums, pv?.discord?.since?.startsWith('20')])
  check('…and (0.9.18) which of the forums are media channels, which come as galleries', [1, ['gallery']], [pv?.discord?.media, pv?.discord?.mediaNames])
  check('…and the sounds it can use and the events still to come (0.9.11)', [3, 4], [pv?.sounds, pv?.events])
  check('a 429 from Discord was waited out', true, mock.throttled)
  const importId = looked.json.import.id
  const [stored] = await query(`select source, source_ref, source_secret, upload_path from server_archives where id = $1`, [importId])
  check('the token is kept encrypted with the job, never as typed', ['discord', '100', true, null], [stored.source, stored.source_ref, !!stored.source_secret && stored.source_secret !== TOKEN, stored.upload_path])
  check('starting needs the confirmation', 400, (await http(I.cookie, 'POST', `/api/server-imports/${importId}/start`, {})).status)
  // The preview's icon (0.9.19): fetched through this instance with the bot's token and re-encoded, for the owner only
  const iconRes = await fetch(`${BASE}/api/server-imports/${importId}/icon`, { headers: { cookie: I.cookie, origin: ORIGIN } })
  const iconBytes = Buffer.from(await iconRes.arrayBuffer())
  check('the preview’s icon comes through this instance, re-encoded as WebP', [200, 'image/webp', 'WEBP', true],
    [iconRes.status, iconRes.headers.get('content-type'), iconBytes.subarray(8, 12).toString('ascii'), mock.calls.includes('/cdn/icons/100/abc123.png')])
  const other = await signUp(P, 'o', 'Oz Other')
  users.push(other)
  check('…and only for whoever looked', 404, (await http(other.cookie, 'GET', `/api/server-imports/${importId}/icon`)).status)
  mock.slowCdn = 700
  check('started', 202, (await http(I.cookie, 'POST', `/api/server-imports/${importId}/start`, { confirm: true })).status)
  // The first step counted as it goes (0.9.19): watched while the slow CDN hands over the icon, emoji and sounds
  const seen = []
  for (const until = Date.now() + 30_000; Date.now() < until;) {
    const j = (await http(I.cookie, 'GET', '/api/server-imports')).json.import
    if (j?.status !== 'working') break
    if (j.progress?.step === 'structure') seen.push([j.progress.done, j.progress.total])
    await sleep(100)
  }
  mock.slowCdn = 0
  const total = seen.at(-1)?.[1]
  check('the progress moves through "Channels, roles and emoji": items done of items known, never past them', [true, true, true],
    [total > 0 && seen.every(([, t]) => t === total), seen.some(([d]) => d > 0 && d < total), seen.every(([d], i) => d <= total && (i === 0 || d >= seen[i - 1][0]))])
  const job = await settled(I.cookie)
  check('done, with a report', ['ready', true, 8, 5, 2, 0], [job?.status, !!job?.serverId, job?.report?.channels, job?.report?.roles, job?.report?.emoji, job?.report?.messages])
  check('…that counts the sounds and events made (0.9.11)', [2, 3], [job?.report?.sounds, job?.report?.events])
  if (job?.serverId) made.push(job.serverId)
  const skipped = (job?.report?.skipped ?? []).map((s) => `${s.what} — ${s.why}`).join('\n')
  check('the report names the untranslated permission, the bot’s role, the bots and webhooks to set up again, and what stays on Discord',
    [true, true, true, true],
    [/Priority Speaker/.test(skipped) && !/Manage Events/.test(skipped), /MEE6\)/.test(skipped), /MEE6, Dyno.*GitHub, Shop status/.test(skipped), /Messages, forum posts, pins/.test(skipped)])
  check('…and no longer the stage or the forum, which came (0.9.11), nor (0.9.18) the media channel or the announcement channel', [false, false, false, false], [/town-hall/.test(skipped), /showcase/.test(skipped), /#gallery/.test(skipped), /#announcements/.test(skipped)])
  const changed = (job?.report?.changed ?? []).map((s) => `${s.what} — ${s.why}`)
  check('…which came along as something else (0.9.18): the media channel as a gallery, the announcement channel as a text channel', [2, true, true],
    [changed.length, changed.some((c) => /^#gallery \(a media channel\) — A gallery here: a forum with the Gallery layout, its tags kept\. Each post needs a picture/.test(c)), changed.some((c) => /^#announcements \(an announcement channel\) — A text channel here/.test(c))])
  check('…the sound that wasn’t audio, the event whose channel stayed behind, the repeating one, and who was Interested', [true, true, true, true],
    [/1 sound — /.test(skipped), /1 event — Its stage or voice channel/.test(skipped), /1 repeating event — /.test(skipped), /Who was Interested/.test(skipped)])
  const [srv] = await query(`select name, description, discord_guild_id, icon_url, icon_style from servers where id = $1`, [job.serverId])
  check('the server, with its Discord id and its icon from Discord’s CDN', ['Kestrel Makers', 'The neighbourhood’s makerspace.', '100', true, 'image'], [srv.name, srv.description, srv.discord_guild_id, !!srv.icon_url, srv.icon_style])
  const chans = await query(`select id, name, type, topic, parent_id, member_limit, slow_mode_seconds, is_private, discord_channel_id from channels where server_id = $1 order by name`, [job.serverId])
  check('channels: the category, text and announcement channels as text, the voice channel with its limit, and (0.9.11) the forum and media channels as forums and the stage as a stage',
    ['Shop:category', 'announcements:text', 'bench-call:voice', 'gallery:forum', 'general:text', 'showcase:forum', 'stewards:text', 'town-hall:stage'], chans.map((c) => `${c.name}:${c.type}`))
  const [show] = await query(`select forum_require_tag, forum_sort, topic, slow_mode_seconds from channels where id = $1`, [chans.find((c) => c.name === 'showcase').id])
  check('a forum keeps what it asks of a post, its order, its guidelines and its slow mode', [true, 'newest', 'Show what you made. One project a post.', 60], [show.forum_require_tag, show.forum_sort, show.topic, show.slow_mode_seconds])
  const layouts = await query(`select name, forum_layout from channels where server_id = $1 and type = 'forum' order by name`, [job.serverId])
  check('a media channel (type 16) is a gallery: a forum with the Gallery layout (0.9.18); a forum keeps the List layout', [['gallery', 'gallery'], ['showcase', 'list']], layouts.map((c) => [c.name, c.forum_layout]))
  const tags = await query(`select name, moderated, color is not null as colored, discord_tag_id from forum_tags where channel_id = $1 order by position`, [chans.find((c) => c.name === 'showcase').id])
  check('…and its tags with their Discord ids: a plain emoji in front of the name, the moderators’ one marked, a nameless one left out', [['🪵 Wood', false, true, '601'], ['Featured', true, true, '602']], tags.map((t) => [t.name, t.moderated, t.colored, t.discord_tag_id]))
  const stageRules = await query(`select o.allow::text as allow from channel_overrides o join channels c on c.id = o.channel_id where c.server_id = $1 and c.name = 'town-hall'`, [job.serverId])
  check('a stage’s moderators on Discord (Mute and Move there) manage the stage here', true, stageRules.length === 1 && (BigInt(stageRules[0].allow) & (1n << 30n)) !== 0n)
  const sounds = await query(`select name, duration_ms, url from server_sounds where server_id = $1 order by name`, [job.serverId])
  check('the soundboard’s sounds fetched from Discord’s CDN: a 5.2 second one fits, a long name is cut, the unavailable one and the one that isn’t audio are left', [['A name far longer than a', true], ['Airhorn', true]], sounds.map((s) => [s.name, s.duration_ms > 900 && s.duration_ms <= 5250 && s.url.endsWith('.mp3')]))
  const events = await query(`select e.name, e.kind, c.name as channel, e.place, e.ends_at is not null as ends, e.created_by from server_events e left join channels c on c.id = e.channel_id where e.server_id = $1 order by e.starts_at`, [job.serverId])
  check('the events still to come: on the stage, in the voice channel, and somewhere else; the one that’s over stays behind', [['October shop meeting', 'stage', 'town-hall', null, false], ['Glue-up night', 'voice', 'bench-call', null, true], ['Lumber yard run', 'place', null, 'Kestrel Timber, bay 4', true]],
    events.map((e) => [e.name, e.kind, e.channel, e.place, e.ends]))
  check('…made by the person who imported', true, events.every((e) => e.created_by === I.id))
  check('…on the dates Discord had for them', [true, true], [Math.abs(new Date((await query(`select starts_at from server_events where server_id = $1 and name = 'October shop meeting'`, [job.serverId]))[0].starts_at) - new Date(COMING[0].scheduled_start_time)) < 1000, (await query(`select count(*)::int as n from server_events where server_id = $1 and starts_at > now() + interval '2 days'`, [job.serverId]))[0].n === 3])
  const by = (name) => chans.find((c) => c.name === name)
  check('…each with its Discord id, its topic, its slow mode and its parent', ['402', 'Day to day', 30, true, 5], [by('general').discord_channel_id, by('general').topic, by('stewards').slow_mode_seconds, by('general').parent_id === by('Shop')?.id, by('bench-call').member_limit])
  check('a channel @everyone can’t see on Discord is private here', true, by('stewards').is_private)
  const rolesHere = await query(`select name, permissions::text as permissions, color, position, mentionable, discord_role_id from roles where server_id = $1 order by position`, [job.serverId])
  check('roles in Discord’s order with their Discord ids; the bot’s own role left out', ['@everyone:100', 'Metal:202', 'Members (Discord):204', 'Woodshop:201', 'Moderator:205'], rolesHere.map((r) => `${r.name}:${r.discord_role_id}`))
  const ownModerator = (await query(`select name, color, seeded from roles where server_id = $1 and discord_role_id = '205'`, [job.serverId]))[0]
  check('a Discord role named Moderator in the old seeded colour stays its own: not marked, not renamed (0.9.21)', ['Moderator', '#2f7d70', null], [ownModerator?.name, ownModerator?.color, ownModerator?.seeded])
  const membersRole = rolesHere.find((r) => r.discord_role_id === '204')
  check('a Discord role named Members, beside the base role shown as Members, is "Members (Discord)", its permissions and color as they were (0.9.19)', [String(1 | 2 | 16), '#3b82f6', true],
    [membersRole?.permissions, membersRole?.color, membersRole?.mentionable])
  const wood = rolesHere.find((r) => r.name === 'Woodshop')
  check('Mute and Move together are what runs a stage on Discord: Manage stage here (0.9.11)', true, (BigInt(rolesHere.find((r) => r.name === 'Metal').permissions) & (1n << 30n)) !== 0n)
  check('permissions translated: View, Send, Attach, Video and (0.9.11) Manage Events came; Priority Speaker had nowhere to go', [String((1 | 2 | 16 | (1 << 20)) + 2 ** 33), '#c2410c', true], [wood.permissions, wood.color, wood.mentionable])
  check('@everyone’s permissions translated too, Add Reactions among them (0.9.11)', String((1 | 2 | 4) + 2 ** 27), rolesHere[0].permissions)
  const emoji = await query(`select name, animated from server_emoji where server_id = $1 order by name`, [job.serverId])
  check('emoji fetched from Discord’s CDN, the unavailable one left out', ['saw:false', 'spin:true'], emoji.map((e) => `${e.name}:${e.animated}`))
  const listedEmoji = (await http(I.cookie, 'GET', `/api/servers/${job.serverId}/emoji`)).json.emoji
  check('…listed as imported from Discord, with nobody named as their uploader (0.9.19)', [['discord', null], ['discord', null]], listedEmoji.map((e) => [e.importedFrom, e.createdBy]))
  // (the job is marked ready before its audit line and notice are written: wait for both, as CI's slower runners need)
  for (const end = Date.now() + 8000; Date.now() < end; await sleep(100)) {
    const [{ ok }] = await query(`select exists (select 1 from user_notices n join audit_log a on a.action = 'server.import' and a.server_id = $1 where n.user_id = $2 and n.created_at >= a.created_at) as ok`, [job.serverId, I.id])
    if (ok) break
  }
  const notices = await query(`select kind, text from user_notices where user_id = $1 order by created_at desc limit 1`, [I.id])
  check('the notice for a finished Discord import is its own kind, titled for it on the page, not as a server archive (0.9.19)', ['discord-import', true], [notices[0]?.kind, /has been imported from Discord/.test(notices[0]?.text ?? '')])
  check('the token is gone once the job ends', null, (await query(`select source_secret from server_archives where id = $1`, [importId]))[0].source_secret)
  const [audit] = await query(`select details from audit_log where action = 'server.import' and server_id = $1 limit 1`, [job.serverId])
  check('audited as an import from Discord', ['Discord', '100'], [audit?.details?.from, audit?.details?.guildId])
  check('the bot was never asked for members or messages', [], mock.calls.filter((c) => /members|messages/.test(c)))

  // ------------------------------------------------------------ a bot that may not read sounds or events
  await query(`delete from servers where id = $1`, [job.serverId]); made.length = 0
  mock.extras = false
  const plain = await http(I.cookie, 'POST', '/api/server-imports/discord', { token: TOKEN, guildId: '100' })
  check('refused the sounds and events by Discord: the server is still described, without them', [201, 0, 0], [plain.status, plain.json?.import?.preview?.sounds, plain.json?.import?.preview?.events])
  await http(I.cookie, 'POST', `/api/server-imports/${plain.json.import.id}/start`, { confirm: true })
  const again = await settled(I.cookie)
  if (again?.serverId) made.push(again.serverId)
  check('…and imported, with its channels', ['ready', 8, undefined], [again?.status, again?.report?.channels, again?.report?.sounds])
} finally {
  server.close()
  for (const id of made) await query(`delete from servers where id = $1`, [id])
  for (const u of users) await deleteAccount(u)
}
await finish()
