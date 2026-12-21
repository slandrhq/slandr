// Postgres ending connections that are in use (1.0.1): its process killed, someone's pg_terminate_backend, or the 60 s a
// transaction may sit with nothing sent (db/index.ts). The pool listens for an error only on its idle connections, and one
// taken out that Postgres ended threw where nothing caught it: the whole server exited, and every request and live
// connection with it. Now the query in flight fails (503 STORE_UNAVAILABLE), the server stays up, its live connections
// too, and the pool is whole again.
//
//  - waiting: ten changes to one server, each in a transaction waiting for its row (which this suite holds), ended;
//  - held: connections ended while their transaction is open with nothing in flight (idle in transaction), caught by
//    ending every connection the server has, again and again, under traffic that opens transactions;
//  - at random: a few hundred connections ended whatever they're at, so that some end as a transaction begins (Drizzle sends
//    BEGIN before the `try` that gives the connection back: each such one used to cost the pool a place for good);
//  - idle: every connection ended with nothing going on;
// and after each, the same process answers thirty requests at once, the pool still has its ten places, and a message goes
// over the connection from before.
//
// Lane-level, like timeouts.test.mjs: it starts its own API from the source (tsx src/app.ts) on a free port, against the
// lane's own database and Redis (NODE_ENV=test), and ends only that API's connections, which carry a name of their own
// (application_name in its DATABASE_URL), never this suite's or another API's.
//   node apps/server/test/resilience/connection-ended.test.mjs        SERVER_LOG=<a file for the server's log>
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { freePort } from './storeProxy.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const serverDir = path.join(REPO, 'apps/server')
const tsx = path.join(serverDir, 'node_modules/tsx/dist/cli.mjs')
const pg = createRequire(path.join(serverDir, 'package.json'))('pg')
const PORT = await freePort()
process.env.API_URL = `http://127.0.0.1:${PORT}`
const { check, finish, http, signUp, deleteAccount, cleanupLeftovers, connect, emit, sleep, query } = await import('../integration/helpers.mjs')

// (the server's own connections to Postgres, by name; a database address that has settings already keeps them)
const NAME = `it-ended-${process.pid}`
const itsDatabase = `${process.env.DATABASE_URL}${process.env.DATABASE_URL.includes('?') ? '&' : '?'}application_name=${NAME}`

const child = spawn(process.execPath, [tsx, 'src/app.ts'], {
  cwd: serverDir, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', BETTER_AUTH_URL: `http://127.0.0.1:${PORT}`, SLANDR_PLUGINS: '', DATABASE_URL: itsDatabase },
})
let out = ''
child.stdout.on('data', (d) => { out += d })
child.stderr.on('data', (d) => { out += d })
let exited = null
child.once('exit', (code, signal) => { exited = { code, signal } })
const health = () => fetch(`${process.env.API_URL}/health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.status, () => 0)
for (let i = 0; i < 180 && (await health()) !== 200; i++) await sleep(500)

const ended = { active: 0, 'idle in transaction': 0, idle: 0 }
/** End its connections in the states given; how many were ended */
async function end(states) {
  const rows = await query(`select pid, state, pg_terminate_backend(pid) from pg_stat_activity
    where datname = current_database() and application_name = $1 and state = any($2::text[])`, [NAME, states])
  for (const r of rows) ended[r.state]++
  return rows.length
}

const P = 'it-ended'
const holder = new pg.Client({ connectionString: process.env.DATABASE_URL })
let O = null
let socket = null
try {
  if ((await health()) !== 200) throw new Error(`the API didn't start:\n${out.slice(-3000)}`)
  await cleanupLeftovers(P)
  await holder.connect()
  O = await signUp(P, 'owner', 'Enda Ended')
  const { server, defaultChannelId } = (await http(O.cookie, 'POST', '/api/servers', { name: 'Ended' })).json
  const base = `/api/servers/${server.id}`
  socket = await connect(O)
  await emit(socket, 'channel:join', { channelId: defaultChannelId })
  const started = socket.id
  /** The same server still there and whole: thirty requests at once, and a message over the connection from before */
  /** How many connections the pool can still give: the changes waiting in the database for the server's row, held here, of 14 asked for */
  const places = async () => {
    if (exited) return 0
    await holder.query('begin')
    await holder.query('select 1 from servers where id = $1 for update', [server.id])
    const asked = Array.from({ length: 14 }, (_, i) => http(O.cookie, 'PATCH', base, { name: `Place ${i}` }).catch(() => null))
    let most = 0
    for (let i = 0; i < 30 && most < 10; i++) {
      await sleep(100)
      most = Math.max(most, Number((await query(`select count(*) n from pg_stat_activity where datname = current_database() and application_name = $1 and wait_event_type = 'Lock'`, [NAME]))[0].n))
    }
    await holder.query('rollback')
    await Promise.all(asked)
    return most
  }
  const whole = async (after) => {
    const answers = exited ? [] : await Promise.all(Array.from({ length: 30 }, () => http(O.cookie, 'GET', `${base}/channels`).then((r) => r.status, () => 0)))
    const pool = await places()
    const said = exited ? null : await emit(socket, 'message:send', { channelId: defaultChannelId, content: `after ${after}`, nonce: crypto.randomUUID() }).catch(() => null)
    check(`${after}: the server is still up (the same process), thirty requests at once are answered, the pool has its ten places, and the live connection from before still sends`,
      [null, 30, 10, true, started], [exited, answers.filter((s) => s === 200).length, pool, said?.success ?? false, socket.id])
  }

  // ------------------------------------------------------------------ waiting for a row
  await holder.query('begin')
  await holder.query('select 1 from servers where id = $1 for update', [server.id])
  const changes = Array.from({ length: 10 }, (_, i) => http(O.cookie, 'PATCH', base, { name: `Ended ${i}` }).then((r) => [r.status, r.json?.code], () => ['gone']))
  let cut = 0
  for (let i = 0; i < 50 && !cut; i++) { await sleep(100); cut = await end(['active']) }
  for (let i = 0; i < 20 && !exited; i++) { await sleep(100); cut += exited ? 0 : await end(['active']) }
  const answered = await Promise.all(changes)
  await holder.query('rollback').catch(() => {})
  check('connections ended while a change waits for a row: at least five of them, each change answered 503 STORE_UNAVAILABLE', [true, 10], [cut >= 5, answered.filter(([s, c]) => s === 503 && c === 'STORE_UNAVAILABLE').length])
  await sleep(300)
  await whole('connections ended waiting')

  // ------------------------------------------------------------------ in an open transaction, with nothing in flight
  let traffic = true
  const statuses = {}
  const busy = Array.from({ length: 12 }, async (_, i) => {
    for (let n = 0; traffic && !exited; n++) {
      const r = await http(O.cookie, 'POST', `${base}/roles`, { name: `r${i}-${n}`, permissions: 0 }).catch(() => ({ status: 'gone' }))
      statuses[r.status] = (statuses[r.status] ?? 0) + 1
      const id = r.json?.role?.id
      if (id) { const d = await http(O.cookie, 'DELETE', `${base}/roles/${id}`).catch(() => ({ status: 'gone' })); statuses[d.status] = (statuses[d.status] ?? 0) + 1 }
    }
  })
  for (let i = 0; i < 400 && ended['idle in transaction'] < 16 && !exited; i++) { await end(['idle in transaction']); await sleep(15) }
  traffic = false
  await Promise.all(busy)
  console.log(`  (ended so far: ${JSON.stringify(ended)}; the traffic's answers: ${JSON.stringify(statuses)})`)
  check('connections ended in an open transaction under traffic: sixteen of them, and every answer is a change made, a 503, or a role gone already',
    [true, []], [ended['idle in transaction'] >= 16, Object.keys(statuses).filter((s) => !['200', '201', '204', '404', '503'].includes(s))])
  await sleep(300)
  await whole('connections ended in a transaction')

  // ------------------------------------------------------------------ whatever they're at
  traffic = true
  const more = Array.from({ length: 40 }, async (_, i) => {
    while (traffic && !exited) {
      const r = await http(O.cookie, 'POST', `${base}/roles`, { name: `m${i}`, permissions: 0 }).catch(() => null)
      const id = r?.json?.role?.id
      if (id) await http(O.cookie, 'DELETE', `${base}/roles/${id}`).catch(() => {})
      await http(O.cookie, 'GET', `${base}/channels`).catch(() => {})
    }
  })
  let atRandom = 0
  for (const t0 = Date.now(); Date.now() - t0 < 25_000 && atRandom < 400 && !exited;) {
    const rows = await query(`select pg_terminate_backend(pid) from (select pid from pg_stat_activity where datname = current_database() and application_name = $1
      and (state = 'idle in transaction' or random() < 0.15) order by random() limit 2) x`, [NAME])
    atRandom += rows.length
    await sleep(8)
  }
  traffic = false
  await Promise.all(more)
  console.log(`  (ended at random: ${atRandom})`)
  check('connections ended at random under traffic: at least a hundred', true, atRandom >= 100)
  await sleep(1500)
  await whole('connections ended at random')

  // ------------------------------------------------------------------ idle
  await Promise.all(Array.from({ length: 10 }, () => http(O.cookie, 'GET', `${base}/channels`)))
  const idle = exited ? 0 : await end(['idle'])
  await sleep(300)
  check('idle connections ended: some were', true, idle > 0)
  await whole('idle connections ended')
  const said = out.split('\n').filter((l) => /A database connection (in use )?dropped/.test(l))
  check('the server’s log says connections in use dropped, with nothing uncaught', [true, false], [said.some((l) => /in use dropped/.test(l)), /nothing to catch it|Uncaught|Unhandled 'error' event/i.test(out)])
} catch (err) {
  check('the suite ran to the end', 'no error', String(err?.stack ?? err))
} finally {
  socket?.disconnect()
  await holder.end().catch(() => {})
  if (O && !exited) await deleteAccount(O).catch(() => {})
  if (process.env.SERVER_LOG) writeFileSync(process.env.SERVER_LOG, out)
  child.kill('SIGTERM')
  for (let i = 0; i < 100 && !exited; i++) await sleep(100)
  if (!exited) child.kill('SIGKILL')
}
await finish()
