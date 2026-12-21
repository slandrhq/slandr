// Deleting a channel (lib/channelDeletion.ts): one with a lot in it is emptied some at a time, so four at once keep
// nobody's channel, permission or role change waiting; once it has begun, it's finished, whatever happens to whoever asked, and what came meanwhile goes too, files and invitations
// included; the audit log says when it was decided and how it ended. Deletions are held on the way here by the test's
// own connection (a lock on a message's row), so what's asked meanwhile certainly falls in the middle.
//   node apps/server/test/integration/channel-deletion.test.mjs        (needs the API and DATABASE_URL)
//   (SLOW=0 leaves out the two that take half a minute; UPLOADS_DIR: the files' checks look on the disk)
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { BASE, check, cleanupLeftovers, connect, emit, envVar, finish, http, joinByInvite, ORIGIN, PASSWORD, query, REPO, signUp, sleep } from './helpers.mjs'

const pg = createRequire(`${REPO}/apps/server/package.json`)('pg')
const P = 'it-chandel'
await cleanupLeftovers(P)
const L = new pg.Client({ connectionString: envVar('DATABASE_URL') })
await L.connect()

const n = async (sql, ...params) => Number((await query(`select count(*) as n from ${sql}`, params))[0].n)
const messagesIn = (channel) => n('messages where channel_id = $1', channel)
const there = (channel) => n('channels where id = $1', channel)
// Top-level messages, oldest first a second apart, and a reply to the first of them after all of those
async function fill(channel, author, count, { replies = 0 } = {}) {
  await query(`insert into messages (channel_id, author_id, content, created_at) select $1, $2, 'line ' || g, now() - interval '1 day' + g * interval '1 second' from generate_series(1, $3::int) g`, [channel, author, count])
  if (replies) await query(`insert into messages (channel_id, author_id, content, parent_id, created_at) select $1, $2, 'reply ' || g, (select id from messages where channel_id = $1 order by created_at limit 1), now() - interval '1 hour' + g * interval '1 second' from generate_series(1, $3::int) g`, [channel, author, replies])
}
// Holds the channel's newest message: its deletion gets that far and waits
const hold = async (...channels) => { await L.query('begin'); for (const c of channels) await L.query('select 1 from messages where channel_id = $1 order by created_at desc limit 1 for update', [c]) }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const upload = async (u, channelId) => {
  const form = new FormData(); form.append('file', new Blob([PNG], { type: 'image/png' }), 'dot.png')
  const r = await fetch(`${BASE}/api/attachments?channelId=${channelId}`, { method: 'POST', body: form, headers: { cookie: u.cookie, origin: ORIGIN } })
  const { id } = (await r.json()).attachment
  return { id, key: (await query('select storage_key from attachments where id = $1', [id]))[0].storage_key }
}
// On the disk, where the suite is told the folder (UPLOADS_DIR); else by what the row says alone
const onDisk = (key) => (process.env.UPLOADS_DIR ? existsSync(`${process.env.UPLOADS_DIR}/${key}`) : false)
const log = async (s, name) => (await query(`select action, actor_id, details from audit_log where server_id = $1 and details->>'channel' = $2 and action like 'channel.delet%' order by created_at`, [s, name]))
// Each message deleted in this channel takes `seconds`, or fails: a database that is slow, or in trouble
const trouble = async (channel, body) => {
  await query(`create or replace function it_chandel_trouble() returns trigger language plpgsql as $f$ begin ${body} return old; end $f$`)
  await query(`create trigger it_chandel_trouble before delete on messages for each row when (old.channel_id = '${channel}') execute function it_chandel_trouble()`)
}
const well = () => query('drop trigger if exists it_chandel_trouble on messages; drop function if exists it_chandel_trouble()')
await well()
const MANAGE = String((1n << 10n) | (1n << 4n) | 1n)

try {
  const O = await signUp(P, 'own', 'Del Owner'), B = await signUp(P, 'bea', 'Del Bea')
  const server = async (who, name) => (await http(who.cookie, 'POST', '/api/servers', { name })).json.server.id
  const channel = async (who, s, name, type = 'text') => (await http(who.cookie, 'POST', `/api/servers/${s}/channels`, { name, type })).json.channel.id
  const del = (who, s, c) => http(who.cookie, 'DELETE', `/api/servers/${s}/channels/${c}`)
  const s = await server(O, 'Del one')
  const kept = await channel(O, s, 'kept')
  await fill(kept, O.id, 5)

  // What's in it goes with it, and nothing else
  const empty = await channel(O, s, 'empty')
  check('an empty channel is deleted', [204, 0], [(await del(O, s, empty)).status, await there(empty)])
  const big = await channel(O, s, 'big')
  await fill(big, O.id, 2500, { replies: 1200 })
  await query(`insert into message_reactions (message_id, user_id, emoji) select id, $2, 'x' from messages where channel_id = $1 limit 500`, [big, O.id])
  await query(`insert into attachments (channel_id, message_id, uploader_id, filename, content_type, bytes) select $1, id, $2, 'a.txt', 'text/plain', 1 from messages where channel_id = $1 limit 1100`, [big, O.id])
  await query(`insert into held_messages (server_id, channel_id, author_id, nonce, content, held_by, filter_name) select $1, $2, $3, 'n' || g, 'held', 'filter', 'f' from generate_series(1, 30) g`, [s, big, O.id])
  check('a channel of 3,700 messages, replies, reactions, files and held messages is deleted', 204, (await del(O, s, big)).status)
  check('… with all of it', [0, 0, 0, 0, 0], [await there(big), await messagesIn(big), await n('attachments where channel_id = $1', big), await n('held_messages where channel_id = $1', big), await n('message_reactions r where not exists (select 1 from messages m where m.id = r.message_id)')])
  check('… and the channel beside it keeps its own', 5, await messagesIn(kept))
  check('deleted again: 404', 404, (await del(O, s, big)).status)
  const little = await channel(O, s, 'little')
  await fill(little, O.id, 100)
  const there1 = await upload(O, little)
  check('one with little in it is deleted at once, files and all', [204, 0, 0, false], [(await del(O, s, little)).status, await there(little), await messagesIn(little), onDisk(there1.key)])
  check('the audit log: one entry for a channel with little in it, two for one with a lot', [['channel.delete'], ['channel.deleting', 'channel.delete']], [(await log(s, 'little')).map((e) => e.action), (await log(s, 'big')).map((e) => e.action)])
  const pages = await channel(O, s, 'handbook', 'pages')
  for (const title of ['One', 'Two']) await http(O.cookie, 'POST', `/api/channels/${pages}/pages`, { title })
  check('a channel of pages has two, each with its discussion', [2, 2], [await n('pages where channel_id = $1', pages), await messagesIn(pages)])
  check('… and is deleted', [204, 0, 0], [(await del(O, s, pages)).status, await there(pages), await n('pages where channel_id = $1', pages)])
  const voice = await channel(O, s, 'talk', 'voice')
  const [{ id: card }] = await query(`insert into messages (channel_id, author_id, content) values ($1, $2, 'come and talk') returning id`, [kept, O.id])
  await query('insert into voice_invites (message_id, channel_id, server_id, inviter_id, invitee_id) values ($1, $2, $3, $4, $5)', [card, voice, s, O.id, B.id])
  check('a voice channel is deleted, and its invitations end', [204, 0, true], [(await del(O, s, voice)).status, await there(voice), (await query('select ended_at is not null as ended from voice_invites where message_id = $1', [card]))[0].ended])
  await query('delete from messages where id = $1', [card])

  // Four on the way keep nobody waiting
  const four = []
  for (let k = 0; k < 4; k++) { const id = await server(O, `Del ${k}`); const c = await channel(O, id, 'old'); await fill(c, O.id, 120); four.push([id, c]) }
  const bs = await server(B, 'Bea’s'), [bc] = (await query(`select id from channels where server_id = $1 and type = 'text'`, [bs])).map((r) => r.id)
  const [ev] = await query('select id from roles where server_id = $1 and position = 0', [bs])
  await hold(...four.map(([, c]) => c))
  const going = four.map(([id, c]) => del(O, id, c))
  await sleep(500)
  const edit = http(B.cookie, 'PUT', `/api/servers/${bs}/channels/${bc}/permissions/role/${ev.id}`, { allow: '0', deny: String(1n << 27n) })
  check('four deletions under way in four servers: another owner’s permission change is answered meanwhile', 200, await Promise.race([edit.then((r) => r.status), sleep(3000).then(() => 'waited 3 s')]))
  const role = http(O.cookie, 'POST', `/api/servers/${four[0][0]}/roles`, { name: 'meanwhile' })
  check('… and so is a role made in one of the four', 201, await Promise.race([role.then((r) => r.status), sleep(3000).then(() => 'waited 3 s')]))
  await L.query('commit')
  await Promise.all([edit, role])
  check('… and the four are deleted', [204, 204, 204, 204], (await Promise.all(going)).map((r) => r.status))

  const mod = async (tag) => {
    const M = await signUp(P, tag, `Del ${tag}`)
    await joinByInvite(O, s, M)
    const r = (await http(O.cookie, 'POST', `/api/servers/${s}/roles`, { name: tag, permissions: MANAGE })).json.role.id
    await http(O.cookie, 'PUT', `/api/servers/${s}/roles/${r}/members/${M.id}`)
    return M
  }

  // Begun, it's finished: the moderator banned in the middle, messages posted in the middle, the app closed in the middle
  const late = await mod('late'), sock = await connect(O)
  const decided = await channel(O, s, 'decided')
  await fill(decided, O.id, 1500)
  await hold(decided)
  const begun = del(late, s, decided)
  const twice = sleep(200).then(() => del(O, s, decided))
  await sleep(500)
  const ban = http(O.cookie, 'PUT', `/api/servers/${s}/bans/${late.id}`, {})
  check('a moderator is banned while their deletion is under way', true, (await Promise.race([ban, sleep(3000).then(() => ({ status: 'waited 3 s' }))])).status < 300)
  await emit(sock, 'message:send', { channelId: decided, content: 'still here', nonce: crypto.randomUUID() })
  await query(`insert into messages (channel_id, author_id, content) select $1, $2, 'more ' || g from generate_series(1, 1100) g`, [decided, O.id])
  check('… people can post in it meanwhile', 2601, await messagesIn(decided))
  await L.query('commit')
  check('… and it’s finished, with what was posted; asked for twice, the second finds it gone', [204, 404, 0, 0], [(await begun).status, (await twice).status, await there(decided), await messagesIn(decided)])


  // What comes while it's emptied goes with it: a file posted, one only uploaded, a voice invitation, pages, held messages
  const busy = await channel(O, s, 'busy', 'voice')
  await fill(busy, O.id, 1500)
  const f0 = await upload(O, busy)
  await hold(busy)
  const emptying = del(O, s, busy)
  await sleep(600)
  check('its files go first', false, onDisk(f0.key))
  const f1 = await upload(O, busy), f2 = await upload(O, busy)
  await query('update attachments set message_id = (select id from messages where channel_id = $1 order by created_at limit 1) where id = $2', [busy, f1.id])
  const [{ id: card2 }] = await query(`insert into messages (channel_id, author_id, content) values ($1, $2, 'come') returning id`, [kept, O.id])
  await query('insert into voice_invites (message_id, channel_id, server_id, inviter_id, invitee_id) values ($1, $2, $3, $4, $5)', [card2, busy, s, O.id, B.id])
  await query(`insert into held_messages (server_id, channel_id, author_id, nonce, content, held_by, filter_name) select $1, $2, $3, 'late' || g, 'held', 'filter', 'f' from generate_series(1, 300) g`, [s, busy, O.id])
  await L.query('commit')
  check('a file posted and one only uploaded while a channel is emptied are gone with it, from storage too', [204, 0, false, false], [(await emptying).status, await n('attachments where channel_id = $1', busy), onDisk(f1.key), onDisk(f2.key)])
  check('… and a voice invitation sent meanwhile has ended', true, (await query('select ended_at is not null as ended from voice_invites where message_id = $1', [card2]))[0].ended)
  await query('delete from messages where id = $1', [card2])

  // What came is a lot: the last turn finds it and empties the channel again before its row goes (a trigger on the
  // channel's invitations puts messages in after the batches that take them, once)
  const again = await channel(O, s, 'again')
  await fill(again, O.id, 1500)
  await query('insert into invites (code, created_by_id, server_id, channel_id) values ($1, $2, $3, $4)', [`itagain${Date.now()}`, O.id, s, again])
  await query(`create or replace function it_chandel_more() returns trigger language plpgsql as $f$ begin
    insert into messages (channel_id, author_id, content) select old.channel_id, '${O.id}', 'late ' || g from generate_series(1, 700) g; return new; end $f$`)
  await query(`create trigger it_chandel_more after update of channel_id on invites for each row when (old.channel_id = '${again}') execute function it_chandel_more()`)
  const twiceEmptied = await del(O, s, again)
  await query('drop trigger it_chandel_more on invites; drop function it_chandel_more()')
  check('700 messages that come after its messages went: the channel is emptied again, then deleted', [204, 0, 0, 2], [twiceEmptied.status, await there(again), await messagesIn(again), (await log(s, 'again')).length])

  // People who go on making things in it can't keep it from ending
  const wiki = await channel(O, s, 'wiki', 'pages')
  for (let k = 0; k < 10; k++) await http(O.cookie, 'POST', `/api/channels/${wiki}/pages`, { title: `P${k}` })
  let making = true, made = 0
  const makers = Array.from({ length: 3 }, async () => { while (making) { const r = await http(O.cookie, 'POST', `/api/channels/${wiki}/pages`, { title: 'more' }); if (r.status < 300) made++; else await sleep(50) } })
  const whileMaking = await del(O, s, wiki)
  making = false
  await Promise.all(makers)
  check('a channel three people go on making pages in is deleted all the same', [204, 0, 0, true], [whileMaking.status, await there(wiki), await n('pages where channel_id = $1', wiki), made > 0])

  // Webhooks go before it, with their accounts; invites to it and forwards from it are let go of
  const named = await channel(O, s, 'named')
  const [m1] = await query(`insert into messages (channel_id, author_id, content) values ($1, $2, 'told') returning id`, [named, O.id])
  for (let k = 0; k < 10; k++) await http(O.cookie, 'POST', `/api/servers/${s}/channels/${named}/webhooks`, { name: `hook ${k}` })
  const hooks = (await query('select user_id from webhooks where channel_id = $1', [named])).map((w) => w.user_id)
  await query(`insert into invites (code, created_by_id, server_id, channel_id) select 'itcd' || g || $3, $2, $4, $1 from generate_series(1, 6000) g`, [named, O.id, String(Date.now()), s])
  const copies = await query(`insert into messages (channel_id, author_id, content) select $1, $2, '' from generate_series(1, 1500) returning id`, [kept, O.id])
  await query(`insert into message_forwards (message_id, source_message_id, source_channel_id, author_id, author_name, content, sent_at) select id, $2, $3, $4, 'O', 'told', now() from unnest($1::uuid[]) id`, [copies.map((c) => c.id), m1.id, named, O.id])
  check('a channel with ten webhooks, 6,000 invites to it and 1,500 forwards from it is deleted', [204, 0], [(await del(O, s, named)).status, await there(named)])
  check('… the webhooks’ accounts with it; the invites and the forwards stay, naming no channel', [10, 0, 6000, 1500], [hooks.length, await n('"user" where id = any($1)', hooks), await n(`invites where server_id = $1 and code like 'itcd%' and channel_id is null`, s), await n('message_forwards where message_id = any($1::uuid[]) and source_channel_id is null and source_message_id is null', copies.map((c) => c.id))])
  await query(`delete from invites where server_id = $1 and code like 'itcd%'`, [s])
  await query('delete from messages where id = any($1::uuid[])', [copies.map((c) => c.id)])

  // Whoever asked deletes their account in the middle: it's finished, everyone hears, and the audit log has both entries
  const asker = await mod('asker'), heard = [], watching = await connect(O)
  watching.onAny((e, p) => heard.push([e, p]))
  const asked = await channel(O, s, 'asked')
  await fill(asked, O.id, 1500)
  await hold(asked)
  const theirs = del(asker, s, asked)
  await sleep(500)
  check('the asker deletes their account while it’s under way', 200, (await Promise.race([http(asker.cookie, 'POST', '/api/auth/delete-user', { password: PASSWORD }), sleep(8000).then(() => ({ status: 'waited 8 s' }))])).status)
  await L.query('commit')
  await theirs
  for (let k = 0; k < 50 && await there(asked); k++) await sleep(100)
  await sleep(300)
  check('… the channel goes, and the members hear of it', [0, 1], [await there(asked), heard.filter(([e, p]) => e === 'channel:deleted' && p.channelId === asked).length])
  check('… and the audit log has both entries, the second naming whoever asked and no account', [['channel.deleting', null, 'Del asker'], ['channel.delete', null, 'Del asker']], (await log(s, 'asked')).map((e) => [e.action, e.actor_id, e.details.actorName]))

  // Stopped on the way by an error: said, and deleting it again finishes it
  const bad = await channel(O, s, 'bad')
  await fill(bad, O.id, 2500)
  await trouble(bad, `if old.content = 'line 900' then raise exception 'in trouble'; end if;`)
  const stopped = await del(O, s, bad)
  await sleep(300)
  check('a deletion the database stops answers 503 and says what’s gone', [503, 'DELETION_STOPPED', 1, 1500], [stopped.status, stopped.json?.code, await there(bad), await messagesIn(bad)])
  check('… the audit log says it started and stopped, and the members’ apps read their lists again', [[['channel.deleting', undefined], ['channel.delete-stopped', 1000]], true], [(await log(s, 'bad')).map((e) => [e.action, e.details.count]), heard.some(([e, p]) => e === 'channels:changed' && p.serverId === s)])
  await well()
  check('… and deleting it again finishes it', [204, 0], [(await del(O, s, bad)).status, await there(bad)])
  watching.disconnect()

  if (process.env.SLOW !== '0') {
    // A thousand rows at 10 ms each is more than a batch has: it's tried at half the size, and half again
    const slow = await channel(O, s, 'slow')
    await fill(slow, O.id, 1200)
    await trouble(slow, 'perform pg_sleep(0.02);')
    const t = Date.now(), r202 = await del(O, s, slow)
    check('a deletion too slow for its batches goes on in smaller ones, and answers 202 after 20 s', [202, true, 1, true], [r202.status, r202.json?.deleting, await there(slow), Date.now() - t > 19_000 && Date.now() - t < 23_000])
    check('… asked for again meanwhile: 202 too, or 404 once it’s gone', true, [202, 404].includes((await del(O, s, slow)).status))
    for (let k = 0; k < 600 && await there(slow); k++) await sleep(100)
    check('… and it’s finished', [0, 0], [await there(slow), await messagesIn(slow)])
    await well()
  }

  sock.disconnect()

  const closed = await channel(O, s, 'closed')
  await fill(closed, O.id, 1500)
  await hold(closed)
  const app = new AbortController()
  const left = fetch(`${BASE}/api/servers/${s}/channels/${closed}`, { method: 'DELETE', headers: { cookie: O.cookie, origin: ORIGIN }, signal: app.signal }).catch((err) => err.name)
  await sleep(500)
  app.abort()
  check('whoever asked closes the app while it’s under way', 'AbortError', await left)
  await L.query('commit')
  for (let k = 0; k < 50 && await there(closed); k++) await sleep(100)
  check('… and it’s finished', [0, 0], [await there(closed), await messagesIn(closed)])

  // Its server deleted while it's emptied: the two take the same messages in two orders, so one waits for the other
  const both = []
  for (let k = 0; k < 4; k++) {
    const s3 = (await http(O.cookie, 'POST', '/api/servers', { name: `Goes ${k}` })).json.server.id, big = await channel(O, s3, 'big')
    await fill(big, O.id, 5000)
    await hold(big)
    const emptied = del(O, s3, big)
    await sleep(400)
    const gone = http(O.cookie, 'DELETE', `/api/servers/${s3}`)
    await sleep(600)
    await L.query('commit')
    both.push([[204, 404].includes((await emptied).status), (await gone).status, await n('servers where id = $1', s3), await messagesIn(big)])
  }
  check('a server deleted while a channel of it is emptied, four times: both go', both.map(() => [true, 204, 0, 0]), both)
} catch (err) { console.log('ERROR', err); check('no error', true, false) }
await well().catch(() => {})
await L.query('rollback').catch(() => {})
await L.end()
await cleanupLeftovers(P)
await finish()
