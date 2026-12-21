// Deleting channels (lib/channelDeletion.ts) beside everything else that takes the same rows (1.0.1): one channel asked for
// eight times at once; channels deleted while their server's roles are deleted, its channels reordered, messages sent
// into them and, every fourth round, the server itself deleted; a server asked for ten times at once; and channels and
// servers with more files than one statement takes values.
//   node apps/server/test/integration/channel-deletion-races.test.mjs        (needs the API and DATABASE_URL)
//   (ROUNDS: rounds of the race, 12 unless set; FILES: files in the big channel and in the big server, 70,000 unless set;
//   UPLOADS_DIR: the file's check looks on the disk; SERVER_LOG: the API's log, where it's at hand: searched for deadlocks, which no answer shows once it's tried again)
import { createRequire } from 'node:module'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { BASE, check, cleanupLeftovers, connect, emit, envVar, finish, http, ORIGIN, query, REPO, signUp, sleep } from './helpers.mjs'

const pg = createRequire(`${REPO}/apps/server/package.json`)('pg')
const P = 'it-chrace'
await cleanupLeftovers(P)
const ROUNDS = Number(process.env.ROUNDS ?? 12), FILES = Number(process.env.FILES ?? 70_000)
const logAt = process.env.SERVER_LOG ? statSync(process.env.SERVER_LOG).size : 0
const H = new pg.Client({ connectionString: envVar('DATABASE_URL') })
await H.connect()
const n = async (sql, ...params) => Number((await query(`select count(*) as n from ${sql}`, params))[0].n)
const O = await signUp(P, 'own', 'Race Owner')
const server = async (name) => (await http(O.cookie, 'POST', '/api/servers', { name })).json.server.id
const channel = async (s, name) => (await http(O.cookie, 'POST', `/api/servers/${s}/channels`, { name, type: 'text' })).json.channel.id
const fill = (c, count) => query(`insert into messages (channel_id, author_id, content, created_at) select $1, $2, 'm' || g, now() - interval '1 day' + g * interval '1 ms' from generate_series(1, $3::int) g`, [c, O.id, count])
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const entries = async (s, name) => (await query(`select action from audit_log where server_id = $1 and details->>'channel' = $2 and action like 'channel.delet%' order by created_at`, [s, name])).map((e) => e.action)

try {
  // ------------------------------------------------------------ one channel, eight times at once
  const s = await server('Eight')
  const c = await channel(s, 'eight')
  await fill(c, 3000)
  await H.query('begin')
  await H.query('select 1 from messages where channel_id = $1 order by created_at desc limit 1 for update', [c])
  const eight = Array.from({ length: 8 }, () => http(O.cookie, 'DELETE', `/api/servers/${s}/channels/${c}`))
  await sleep(700)
  // (the one that empties it waits for the row held here; the others wait for it, with no connection)
  const waiting = await n(`pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()`)
  const other = await Promise.race([http(O.cookie, 'GET', `/api/servers/${s}/channels`).then((r) => r.status), sleep(3000).then(() => 'waited 3 s')])
  await H.query('commit')
  const answers = (await Promise.all(eight)).map((r) => r.status).sort()
  check('one channel deleted by eight requests at once: one connection waits for all of them, and others are answered', [1, 200], [waiting, other])
  check('… one deletes it and seven find it gone', [204, 404, 404, 404, 404, 404, 404, 404], answers)
  check('… and the audit log has it once', ['channel.deleting', 'channel.delete'], await entries(s, 'eight'))
  const small = await channel(s, 'small')
  const eights = (await Promise.all(Array.from({ length: 8 }, () => http(O.cookie, 'DELETE', `/api/servers/${s}/channels/${small}`)))).map((r) => r.status).sort()
  check('the same with nothing in it', [[204, 404, 404, 404, 404, 404, 404, 404], ['channel.delete']], [eights, await entries(s, 'small')])

  // Whoever asked is held elsewhere at that moment (making a server, joining one, their account going): not waited for
  const quick = await channel(s, 'quick')
  await H.query('begin')
  await H.query('select 1 from "user" where id = $1 for update', [O.id])
  const t0 = Date.now(), answer = (await http(O.cookie, 'DELETE', `/api/servers/${s}/channels/${quick}`)).status, took = Date.now() - t0
  await H.query('rollback')
  const [entry] = await query(`select details->>'actorName' as name from audit_log where server_id = $1 and details->>'channel' = 'quick' and action = 'channel.delete'`, [s])
  check('deleted while the asker’s account is held by something else: at once, and the audit log names them', [204, true, 'Race Owner'], [answer, took < 1500, entry?.name])

  // A file posted at that very moment: its message holds the channel until it's in, so the deletion waits for it, counts it
  // and removes it from storage (counted first, its row would go with the channel and the file would stay for ever)
  const kept = await channel(s, 'kept'), posted = await channel(s, 'posted')
  const form = new FormData()
  form.append('file', new Blob([PNG], { type: 'image/png' }), 'dot.png')
  const up = await fetch(`${BASE}/api/attachments?channelId=${kept}`, { method: 'POST', body: form, headers: { cookie: O.cookie, origin: ORIGIN } })
  const [{ storage_key: key }] = await query('delete from attachments where id = $1 returning storage_key', [(await up.json()).attachment.id])
  const onDisk = () => (process.env.UPLOADS_DIR ? existsSync(`${process.env.UPLOADS_DIR}/${key}`) : false)
  const before = onDisk()
  await H.query('begin')
  await H.query(`insert into attachments (channel_id, uploader_id, filename, content_type, bytes, storage_key) values ($1, $2, 'dot.png', 'image/png', 1, $3)`, [posted, O.id, key])
  const goingToo = http(O.cookie, 'DELETE', `/api/servers/${s}/channels/${posted}`)
  await sleep(500)
  await H.query('commit')
  check('a file posted as its channel is deleted is gone from storage with it', [204, !!process.env.UPLOADS_DIR, false], [(await goingToo).status, before, onDisk()])

  // ------------------------------------------------------------ beside what takes the same rows
  const sock = await connect(O)
  const seen = {}, bad = {}
  let left = 0, wrongLog = 0, orphans = 0
  for (let i = 0; i < ROUNDS; i++) {
    const goes = i % 4 === 3
    const id = await server(`Race ${i}`)
    const cs = []
    for (let k = 0; k < 6; k++) cs.push(await channel(id, `c${k}`))
    const rs = []
    for (let k = 0; k < 4; k++) rs.push((await http(O.cookie, 'POST', `/api/servers/${id}/roles`, { name: `r${k}` })).json.role.id)
    await query(`insert into channel_overrides (channel_id, kind, subject_id, allow, deny) select c.id, 'role', r::text, 0, 1 from channels c, unnest($2::text[]) r where c.server_id = $1 on conflict do nothing`, [id, rs])
    // (two with a lot in them, two with little; the last two stay)
    for (const big of cs.slice(0, 2)) await fill(big, 1500)
    await query(`insert into attachments (channel_id, message_id, uploader_id, filename, content_type, bytes) select channel_id, id, $2, 'a.txt', 'text/plain', 1 from messages where channel_id = any($1::uuid[]) and content like '%7'`, [cs, O.id])
    const order = (await query('select id from channels where server_id = $1 order by position desc', [id])).map((r) => r.id)
    const jobs = []
    const at = (ms, what, run) => jobs.push(sleep(Math.random() * ms).then(run).then((r) => {
      const key = `${what} ${r.status}`
      seen[key] = (seen[key] ?? 0) + 1
      if (r.status >= 500) bad[`${key}${goes ? ', its server deleted' : ''}`] = (bad[`${key}${goes ? ', its server deleted' : ''}`] ?? 0) + 1
    }))
    for (const going of cs.slice(0, 4)) for (let k = 0; k < 2; k++) at(15, 'delete channel', () => http(O.cookie, 'DELETE', `/api/servers/${id}/channels/${going}`))
    for (const r of rs) at(25, 'delete role', () => http(O.cookie, 'DELETE', `/api/servers/${id}/roles/${r}`))
    // (one: two at once in opposite orders stop each other, as in 1.0.0)
    at(15, 'reorder', () => http(O.cookie, 'PUT', `/api/servers/${id}/channels/order`, { channelIds: order }))
    for (const going of cs.slice(0, 4)) for (let k = 0; k < 3; k++) jobs.push(sleep(Math.random() * 30).then(() => emit(sock, 'message:send', { channelId: going, content: 'x', nonce: crypto.randomUUID() })))
    if (goes) at(30, 'delete server', () => http(O.cookie, 'DELETE', `/api/servers/${id}`))
    await Promise.all(jobs)
    left += await n('channels where id = any($1::uuid[])', goes ? cs : cs.slice(0, 4))
    orphans += await n('messages where channel_id = any($1::uuid[])', cs.slice(0, 4)) + await n('attachments where channel_id = any($1::uuid[])', cs.slice(0, 4))
    if (goes) left += await n('servers where id = $1', id)
    else for (let k = 0; k < 4; k++) if ((await entries(id, `c${k}`)).filter((a) => a === 'channel.delete').length !== 1) wrongLog++
    // (an owner's servers have a limit)
    if (!goes) await http(O.cookie, 'DELETE', `/api/servers/${id}`)
  }
  sock.disconnect()
  console.log(`${ROUNDS} rounds: ${JSON.stringify(seen)}`)
  // (a role's audit entry written as its server goes is refused, as in 1.0.0)
  check('channels deleted beside role deletions, reorders, sends and their server’s deletion: none fails for the others', [], Object.keys(bad).filter((k) => k !== 'delete role 500, its server deleted'))
  check('… nothing is left of them, and each is in the audit log once', [0, 0, 0], [left, orphans, wrongLog])
  if (process.env.SERVER_LOG) {
    const log = readFileSync(process.env.SERVER_LOG).subarray(logAt).toString()
    check('… and the API’s log has no deadlock', 0, (log.match(/40P01/g) ?? []).length)
  }

  // ------------------------------------------------------------ a server, while a channel of it is emptied
  // (the batch under way is this suite's: it holds the lock a batch holds, for longer than any other lock is waited for)
  const waits = await server('Waits'), inIt = await channel(waits, 'in-it')
  await H.query('begin')
  await H.query(`select pg_advisory_xact_lock_shared(hashtextextended('server-emptying:' || $1::uuid::text, 0))`, [waits])
  const going = http(O.cookie, 'DELETE', `/api/servers/${waits}`)
  await sleep(700)
  const meanwhile = http(O.cookie, 'DELETE', `/api/servers/${waits}/channels/${inIt}`)
  await sleep(11_000)
  const held = await n(`pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()`)
  const still = [await n('servers where id = $1', waits), await n('channels where id = $1', inIt)]
  await H.query('commit')
  check('a server’s deletion waits for the batch under way of a channel of it, 11 s here, and a deletion asked meanwhile stands back with no connection', [1, [1, 1]], [held, still])
  // (the channel's is told there's no such channel, or no access to it any more: a server that's gone has no members)
  check('… then the server goes, and the channel with it', [204, true, 0], [(await going).status, [403, 404].includes((await meanwhile).status), await n('servers where id = $1', waits)])

  // ------------------------------------------------------------ one server, ten times at once
  // (each deletion of it has no time limit, so each that waited for another would keep a connection, and the pool has ten)
  const ten = await server('Ten')
  await channel(ten, 'in-ten')
  await H.query('begin')
  await H.query(`select pg_advisory_xact_lock_shared(hashtextextended('server-emptying:' || $1::uuid::text, 0))`, [ten])
  const tens = Array.from({ length: 12 }, (_, i) => http(O.cookie, 'DELETE', `/api/servers/${i % 2 ? ten.toUpperCase() : ten}`))
  await sleep(1500)
  const held10 = await n(`pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and wait_event = 'advisory' and pid <> pg_backend_pid()`)
  const reads = await Promise.all(Array.from({ length: 5 }, () => Promise.race([http(O.cookie, 'GET', `/api/servers/${s}/channels`).then((r) => r.status), sleep(3000).then(() => 'waited 3 s')])))
  await H.query('commit')
  const tenAnswers = (await Promise.all(tens)).map((r) => r.status)
  check('one server deleted by twelve requests at once: one connection waits for all of them, and others are answered', [1, [200, 200, 200, 200, 200]], [held10, reads])
  check('… each is told it’s gone, and it’s deleted once', [tens.map(() => 204), 0, 1], [tenAnswers, await n('servers where id = $1', ten), await n(`audit_log where action = 'server.delete' and details->>'server' = 'Ten' and created_at > now() - interval '1 minute'`)])

  // Another process is deleting it (this suite, holding the lock such a deletion holds): asked for again, with no
  // connection kept meanwhile, for longer than five tries take
  const others2 = await server('Elsewhere')
  await H.query('begin')
  await H.query(`select pg_advisory_xact_lock(hashtextextended('server-deleting:' || $1::uuid::text, 0))`, [others2])
  const asked = http(O.cookie, 'DELETE', `/api/servers/${others2}`)
  let kept2 = 0
  for (let i = 0; i < 20; i++) { await sleep(200); kept2 += await n(`pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()`) }
  const there = await n('servers where id = $1', others2)
  await H.query('commit')
  check('a server another process is deleting: a second deletion waits with no connection, for 4 s here, then finishes', [0, 1, 204, 0], [kept2, there, (await asked).status, await n('servers where id = $1', others2)])

  // ------------------------------------------------------------ a server beside changes of its channels' permissions
  // (they take the same rows in other orders, and Postgres ends one: the server's deletion starts again, as its files are
  // gone by then. Which changes fail is left as in 1.0.0)
  const went = []
  for (let i = 0; i < Math.min(ROUNDS, 10); i++) {
    const id = await server(`Edited ${i}`)
    const cat = (await http(O.cookie, 'POST', `/api/servers/${id}/channels`, { name: 'cat', type: 'category' })).json.channel.id
    const cs = []
    for (let k = 0; k < 8; k++) cs.push((await http(O.cookie, 'POST', `/api/servers/${id}/channels`, { name: `c${k}`, type: 'text', parentId: cat })).json.channel.id)
    const rs = []
    for (let k = 0; k < 6; k++) rs.push((await http(O.cookie, 'POST', `/api/servers/${id}/roles`, { name: `r${k}` })).json.role.id)
    await query(`insert into channel_overrides (channel_id, kind, subject_id, allow, deny) select c.id, 'role', r::text, 0, 1 from channels c, unnest($2::text[]) r where c.server_id = $1 on conflict do nothing`, [id, rs])
    const order = (await query('select id from channels where server_id = $1 order by position desc', [id])).map((r) => r.id)
    const jobs = [...cs.slice(0, 6), cat].map((c) => sleep(Math.random() * 30).then(() => http(O.cookie, 'PUT', `/api/servers/${id}/channels/${c}/permissions/role/${rs[4]}`, { allow: '0', deny: String(1n << 27n) })))
    for (const r of rs.slice(0, 3)) jobs.push(sleep(Math.random() * 40).then(() => http(O.cookie, 'DELETE', `/api/servers/${id}/roles/${r}`)))
    jobs.push(sleep(Math.random() * 15).then(() => http(O.cookie, 'PUT', `/api/servers/${id}/channels/order`, { channelIds: order })))
    const status = (await sleep(Math.random() * 40).then(() => http(O.cookie, 'DELETE', `/api/servers/${id}`))).status
    await Promise.all(jobs)
    // (its very first step, the audit entry, may wait its 10 s behind them all, about once in twenty: refused then, with
    // nothing of the server's touched, as in 1.0.0, and it goes when asked again)
    const refused = status === 503 && await n('servers where id = $1', id) === 1 && await n(`audit_log where server_id = $1 and action = 'server.delete'`, id) === 0
    if (refused) console.log(`Edited ${i}: refused before it began`)
    went.push(refused ? (await http(O.cookie, 'DELETE', `/api/servers/${id}`)).status : status)
  }
  check('a server deleted while its permissions, roles and order are changed, ten times: it goes every time, or is refused with nothing touched and goes the next time', went.map(() => 204), went)

  // ------------------------------------------------------------ more files than one statement takes values (65,535)
  const files = async (id, count) => query(`insert into attachments (channel_id, uploader_id, filename, content_type, bytes) select $1, $2, 'a.txt', 'text/plain', 1 from generate_series(1, $3::int)`, [id, O.id, count])
  const many = await channel(s, 'many')
  await files(many, FILES)
  let t = Date.now()
  const del = http(O.cookie, 'DELETE', `/api/servers/${s}/channels/${many}`)
  // (others meanwhile: the longest any waited)
  let longest = 0, done = false
  const others = (async () => { while (!done) { const at = Date.now(); await http(O.cookie, 'GET', `/api/servers/${s}/channels`); longest = Math.max(longest, Date.now() - at); await sleep(20) } })()
  const manyAnswer = (await del).status
  for (let k = 0; k < 1200 && await n('channels where id = $1', many); k++) await sleep(100)
  done = true
  await others
  console.log(`a channel of ${FILES} files: ${Date.now() - t} ms; the longest another request waited ${longest} ms`)
  check(`a channel of ${FILES} files is deleted, and others don’t wait for it`, [true, 0, 0, true], [[202, 204].includes(manyAnswer), await n('channels where id = $1', many), await n('attachments where channel_id = $1', many), longest < 3000])
  const full = await server('Full')
  await files(await channel(full, 'files'), FILES)
  t = Date.now()
  const fullAnswer = (await http(O.cookie, 'DELETE', `/api/servers/${full}`)).status
  console.log(`a server of ${FILES} files: ${Date.now() - t} ms`)
  check('… and so is a server', [204, 0], [fullAnswer, await n('servers where id = $1', full)])
} catch (err) { console.log('ERROR', err); check('no error', true, false) }
await H.query('rollback').catch(() => {})
await H.end()
await cleanupLeftovers(P)
await finish()
