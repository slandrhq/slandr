// A channel with very many messages deleted (lib/channelDeletion.ts, 1.0.1) when the server process goes on the way, and
// from two server processes at once. Before, its files went first and then one statement for everything else, which past
// about 30 s was ended: the files gone, every message left, however often it was tried.
//
//  - many: a channel of MESSAGES messages (300,000 unless set), one in a hundred with a file, emptied while people read
//    and post in another; its process is killed in the middle; the messages left are still there, and deleting it again,
//    at the other process, finishes it, files included;
//  - two: one channel asked for by eight requests at once, four at each process: one deletion in the audit log;
//  - server: a server deleted at one process while a channel of it is emptied by the other.
//
// Lane-level, like timeouts.test.mjs: it starts two APIs of its own from the source (tsx src/app.ts) on free ports,
// against the lane's own database and Redis (NODE_ENV=test; UPLOADS_DIR, so the files can be looked for).
//   node apps/server/test/resilience/channel-deletion-stopped.test.mjs        SERVER_LOG=<a file for the servers' logs>
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { freePort } from './storeProxy.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const serverDir = path.join(REPO, 'apps/server')
const tsx = path.join(serverDir, 'node_modules/tsx/dist/cli.mjs')
const MESSAGES = Number(process.env.MESSAGES ?? 300_000)
let out = ''
async function start() {
  const port = await freePort(), url = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['--import', path.join(path.dirname(tsx), 'loader.mjs'), 'src/app.ts'], {
    cwd: serverDir, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? url, SLANDR_PLUGINS: '' },
  })
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  const health = () => fetch(`${url}/health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.status, () => 0)
  for (let i = 0; i < 180 && (await health()) !== 200; i++) await new Promise((go) => setTimeout(go, 500))
  return { child, url }
}
const one = await start(), two = await start()
process.env.API_URL = two.url
const { check, finish, http, signUp, cleanupLeftovers, connect, emit, sleep, query, ORIGIN } = await import('../integration/helpers.mjs')

const P = 'it-delstop'
await cleanupLeftovers(P)
const n = async (sql, ...params) => Number((await query(`select count(*) as n from ${sql}`, params))[0].n)
// (an answer, or 0 where the process went before it)
const del = (api, who, where) => fetch(`${api.url}/api/servers/${where}`, { method: 'DELETE', headers: { cookie: who.cookie, origin: ORIGIN } })
  .then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }), () => ({ status: 0 }))
const entries = async (s, name) => (await query(`select action from audit_log where server_id = $1 and details->>'channel' = $2 and action like 'channel.delet%' order by created_at`, [s, name])).map((e) => e.action)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const fill = (c, author, count) => query(`insert into messages (channel_id, author_id, content, created_at) select $1, $2, 'line ' || g, now() - interval '30 days' + g * interval '1 second' from generate_series(1, $3::int) g`, [c, author, count])
const until = async (tries, is) => { for (let k = 0; k < tries; k++) { if (await is()) return true; await sleep(50) } return false }

try {
  const O = await signUp(P, 'own', 'Stop Owner')
  const server = async (name) => (await http(O.cookie, 'POST', '/api/servers', { name })).json.server.id
  const channel = async (s, name) => (await http(O.cookie, 'POST', `/api/servers/${s}/channels`, { name, type: 'text' })).json.channel.id
  const s = await server('Stopped'), big = await channel(s, 'big'), beside = await channel(s, 'beside')
  await fill(big, O.id, MESSAGES)
  await query(`insert into attachments (channel_id, message_id, uploader_id, filename, content_type, bytes) select channel_id, id, $2, 'a.txt', 'text/plain', 1 from messages where channel_id = $1 and content like '%00'`, [big, O.id])
  const uploaded = []
  for (let k = 0; k < 5; k++) {
    const form = new FormData()
    form.append('file', new Blob([PNG], { type: 'image/png' }), 'dot.png')
    const r = await fetch(`${two.url}/api/attachments?channelId=${big}`, { method: 'POST', body: form, headers: { cookie: O.cookie, origin: ORIGIN } })
    const { id } = (await r.json()).attachment
    uploaded.push(`${process.env.UPLOADS_DIR}/${(await query('select storage_key from attachments where id = $1', [id]))[0].storage_key}`)
    await query('update attachments set message_id = (select id from messages where channel_id = $1 order by created_at limit 1) where id = $2', [big, id])
  }
  check('a file sent in it is on the disk', true, uploaded.every((f) => existsSync(f)))

  // Killed in the middle
  const killed = del(one, O, `${s}/channels/${big}`)
  const some = await until(1200, async () => (await n('messages where channel_id = $1', big)) < MESSAGES * 0.8)
  one.child.kill('SIGKILL')
  // (no answer, unless the 20 seconds had passed)
  check('the process emptying it is killed in the middle', [true, true], [some, [0, 202].includes((await killed).status)])
  await sleep(500)
  const rest = await n('messages where channel_id = $1', big)
  check('… the channel is there with the messages that hadn’t gone, the audit log with its start', [1, true, ['channel.deleting']], [await n('channels where id = $1', big), rest > 0 && rest < MESSAGES, await entries(s, 'big')])

  // Again, at the other process, with people about
  const sock = await connect(O)
  const took = { read: [], send: [] }
  let done = false
  const about = (async () => {
    while (!done) {
      let at = Date.now()
      const read = await http(O.cookie, 'GET', `/api/servers/${s}/channels/${beside}/messages?limit=50`)
      took.read.push(read.status === 200 ? Date.now() - at : Infinity)
      at = Date.now()
      const sent = await emit(sock, 'message:send', { channelId: beside, content: 'meanwhile', nonce: crypto.randomUUID() })
      took.send.push(sent.success ? Date.now() - at : Infinity)
      await sleep(100)
    }
  })()
  const t = Date.now()
  const again = await del(two, O, `${s}/channels/${big}`), answered = Date.now() - t
  check('deleting it again goes on from there: answered within 20 s or so, deleted or being deleted', [true, true], [again.status === 204 || (again.status === 202 && again.json?.deleting === true), answered < 23_000])
  check('… and it’s finished, files included', [true, 0, 0, false], [await until(6000, async () => !(await n('channels where id = $1', big))), await n('messages where channel_id = $1', big), await n('attachments where channel_id = $1', big), uploaded.some((f) => existsSync(f))])
  done = true
  await about
  const most = (list) => Math.max(...list), median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1]
  console.log(`${rest} of ${MESSAGES} messages left to the second: answered ${again.status} after ${answered} ms, gone after ${Date.now() - t} ms; beside it ${took.read.length} reads (median ${median(took.read)} ms, most ${most(took.read)}) and as many sends (median ${median(took.send)} ms, most ${most(took.send)})`)
  check('… and those reading and posting in another channel meanwhile were answered within 2 s', true, most(took.read) < 2000 && most(took.send) < 2000)
  check('… the audit log has both starts and one end', ['channel.deleting', 'channel.deleting', 'channel.delete'], await entries(s, 'big'))

  // Two processes at once
  const three = await start()
  for (const count of [0, 3000]) {
    const c = await channel(s, `both-${count}`)
    await fill(c, O.id, count)
    const answers = (await Promise.all(Array.from({ length: 8 }, (_, k) => del(k % 2 ? two : three, O, `${s}/channels/${c}`)))).map((r) => r.status).sort()
    check(`a channel of ${count} messages deleted by eight requests at two processes: one deletes it, and the audit log has it once`, [[204, 404, 404, 404, 404, 404, 404, 404], 0, 1],
      [answers, await n('messages where channel_id = $1', c), (await entries(s, `both-${count}`)).filter((a) => a === 'channel.delete').length])
  }
  // (more files than messages to speak of: both take the same thousand rows at a time)
  const files = await channel(s, 'files')
  await query(`insert into attachments (channel_id, uploader_id, filename, content_type, bytes) select $1, $2, 'a.txt', 'text/plain', 1 from generate_series(1, 20000)`, [files, O.id])
  const both = (await Promise.all([del(two, O, `${s}/channels/${files}`), del(three, O, `${s}/channels/${files}`)])).map((r) => r.status).sort()
  check('a channel of 20,000 files deleted at both', [[204, 404], 0], [both, await n('attachments where channel_id = $1', files)])

  // Its server, at the other process
  const ends = []
  for (let k = 0; k < 5; k++) {
    const gone = await server(`Goes ${k}`), c = await channel(gone, 'big')
    await fill(c, O.id, 20_000)
    const emptied = del(three, O, `${gone}/channels/${c}`)
    await until(400, async () => (await n('messages where channel_id = $1', c)) < 18_000)
    const went = await del(two, O, gone)
    ends.push([went.status, [204, 404].includes((await emptied).status), await n('servers where id = $1', gone), await n('messages where channel_id = $1', c)])
  }
  check('a server deleted at one process while the other empties a channel of it, five times: both go', ends.map(() => [204, true, 0, 0]), ends)
  sock.disconnect()
  three.child.kill()
} catch (err) { console.log('ERROR', err); check('no error', true, false) }
if (process.env.SERVER_LOG) writeFileSync(process.env.SERVER_LOG, out)
check('the servers’ logs have no deadlock', 0, (out.match(/40P01/g) ?? []).length)
await cleanupLeftovers(P)
one.child.kill()
two.child.kill()
await finish()
