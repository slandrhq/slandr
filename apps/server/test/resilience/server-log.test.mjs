// What the server's own log keeps (0.10.0, F7, S99; W11's W11-7), the log Docker keeps by size alone. Three things
// that wrote people's details into it:
//  - live connections: 100 sockets from 10 accounts. Before, 100 "Socket connected" lines at info, each with its
//    account's id (a record of when each account connected); now none at info (the line is at debug, off in
//    production);
//  - a request that fails in a query given an email address and a token (HEALTH_TEST_ENDPOINTS' test-error, ?query=1:
//    a key already taken, which Postgres quotes back). Before, the 500's line carried what the query was given, and the
//    key; now the query stays, with "params: ‹values›" and the key's value cut, and its stack keeps Slandr's frame;
//  - a mail the mail server refuses, its address in the answer (the suites' mail trap, refusing one recipient; the data
//    download's "ready" mail). Before, the transport's error with the address in its message, its answer and its list
//    of refused recipients; now only its kind (EENVELOPE, 550, RCPT).
// Health's Recent errors still has the 500, cleaned as before.
//
// Lane-level, like timeouts.test.mjs: it starts its own API from the source (tsx src/app.ts) on a free port against the
// lane's database and Redis, NODE_ENV=test (whose log level is debug: "at info" is read from the pretty log's level
// word) and HEALTH_TEST_ENDPOINTS=on, and reads what that server writes. It sets the instance's mail server to its own
// trap for a moment and puts it back. Needs the lane's Creator (creator@test.local, first-run.mjs).
//   node apps/server/test/resilience/server-log.test.mjs        SERVER_LOG=<a file for the server's log>
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { freePort } from './storeProxy.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const serverDir = path.join(REPO, 'apps/server')
const tsx = path.join(serverDir, 'node_modules/tsx/dist/cli.mjs')
const PORT = await freePort()
process.env.API_URL = `http://127.0.0.1:${PORT}`
const { check, finish, http, signUp, signIn, deleteAccount, cleanupLeftovers, connect, sleep, startMailTrap, takeOverEmail, restoreEmail, emailOn } = await import('../integration/helpers.mjs')

const ACCOUNTS = 10, SOCKETS_EACH = 10
const EMAIL = `planted-${Date.now()}@example.com`
const TOKEN = `plantedResetToken${Date.now()}`
// eslint-disable-next-line no-control-regex
const plain = (text) => text.replace(/\x1b\[[0-9;]*m/g, '')

const child = spawn(process.execPath, [tsx, 'src/app.ts'], {
  cwd: serverDir, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', BETTER_AUTH_URL: `http://127.0.0.1:${PORT}`, SLANDR_PLUGINS: '', NODE_ENV: 'test', HEALTH_TEST_ENDPOINTS: 'on' },
})
let out = ''
child.stdout.on('data', (d) => { out += d })
child.stderr.on('data', (d) => { out += d })
const exited = new Promise((resolve) => child.once('exit', resolve))
const health = () => fetch(`${process.env.API_URL}/health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.status, () => 0)
for (let i = 0; i < 180 && (await health()) !== 200; i++) await sleep(500)

const P = 'it-slog'
const users = []
const sockets = []
let mailRow = null
let trap = null
try {
  if ((await health()) !== 200) throw new Error(`the API didn't start:\n${plain(out).slice(-3000)}`)
  await cleanupLeftovers(P)
  const creator = await signIn('creator@test.local')
  if (creator.status !== 200) throw new Error('no Creator on this instance (creator@test.local): run first-run.mjs')

  // ---------------------------------------------------------------- live connections
  for (let i = 0; i < ACCOUNTS; i++) users.push(await signUp(P, `u${i}`, `Slog ${i}`))
  const mark = out.length
  for (const u of users) for (let j = 0; j < SOCKETS_EACH; j++) sockets.push(await connect(u))
  await sleep(1500)
  const connLines = plain(out.slice(mark)).split('\n').filter((l) => /Socket connected/.test(l))
  const atInfo = connLines.filter((l) => /\bINFO\b/.test(l)).length
  console.log(`  (S99) ${sockets.length} sockets from ${users.length} accounts: "Socket connected" ${atInfo} at info, ${connLines.length - atInfo} at debug`)
  check(`${ACCOUNTS * SOCKETS_EACH} live connections from ${ACCOUNTS} accounts write no line at info`, [ACCOUNTS * SOCKETS_EACH, 0], [sockets.length, atInfo])
  for (const s of sockets) s.disconnect()
  sockets.length = 0

  // ---------------------------------------------------------------- a query that fails, given an email and a token
  const before500 = out.length
  const failed = await http(creator.cookie, 'GET', `/api/instance/host/test-error?query=1&email=${encodeURIComponent(EMAIL)}&token=${TOKEN}`)
  await sleep(500)
  const said = plain(out.slice(before500))
  check('(the failing query answers 500, in words of its own)', [500, false], [failed.status, JSON.stringify(failed.json ?? {}).includes('Failed query')])
  console.log(`  (S99) the 500's lines: the email ${said.split(EMAIL).length - 1} times, the token ${said.split(TOKEN).length - 1}, "params: ‹values›" ${/params: ‹values›/.test(said)}`)
  check('the 500’s line keeps neither the email address nor the token the query was given', [0, 0], [said.split(EMAIL).length - 1, said.split(TOKEN).length - 1])
  check('…but names the query, says its values were taken out, and keeps the stack’s Slandr frame', [true, true, true],
    [/Failed query: insert into verification/.test(said), /params: ‹values›/.test(said), /src\/routes\/instanceHost\/index\.ts:\d+/.test(said)])
  const kept = (await http(creator.cookie, 'GET', '/api/instance/host/errors?service=server')).json?.lines?.find((l) => l.text.includes('insert into verification'))
  check('Health’s Recent errors has it, cleaned as before', [true, false, false], [!!kept, kept?.text.includes(EMAIL) ?? true, kept?.text.includes(TOKEN) ?? true])

  // ---------------------------------------------------------------- a mail the mail server refuses, naming the address
  mailRow = await takeOverEmail()
  const refusedUser = users[0]
  trap = await startMailTrap({ refuse: (to) => to === refusedUser.email.toLowerCase() })
  await emailOn('slandr@test.local', { host: trap.host, port: trap.port, encryption: 'none' })
  const beforeMail = out.length
  const asked = await http(refusedUser.cookie, 'POST', '/api/users/me/export')
  let mailLine = ''
  for (let i = 0; i < 120 && !mailLine; i++) {
    await sleep(500)
    mailLine = plain(out.slice(beforeMail)).split('\n').find((l) => /data download email could not be sent/.test(l)) ?? ''
  }
  const mailSaid = plain(out.slice(beforeMail))
  const address = refusedUser.email
  console.log(`  (S99) the refused mail: asked ${asked.status}, its line ${mailLine ? 'written' : 'not seen'}, the address ${mailSaid.split(address).length - 1} times`)
  check('(a download asked for, and its mail refused by the mail server)', [true, true], [asked.status < 300, !!mailLine])
  check('the refused mail’s lines never name the address', 0, mailSaid.split(address).length - 1)
  check('…only its kind: EENVELOPE, 550, RCPT', [true, true, true], [/EENVELOPE/.test(mailSaid), /550/.test(mailSaid), /RCPT/.test(mailSaid)])
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  if (mailRow) await restoreEmail(mailRow).catch(() => {})
  if (trap) await trap.close().catch(() => {})
  for (const u of users) {
    await deleteAccount(u).catch(() => {})
  }
  if (process.env.SERVER_LOG) writeFileSync(process.env.SERVER_LOG, plain(out))
  child.kill('SIGTERM')
  await Promise.race([exited, sleep(10_000)])
  if (child.exitCode === null) child.kill('SIGKILL')
}
await finish()
