// Many people accepting one invite at once (0.10.0 F9a fix round 1): a lecture's 30 at the same moment, through a server's
// invite and through its vanity link. Each accept's transaction asked the pool for a second connection inside it (an 18+
// server's question, a vanity link's lock and plan, a public server's Join link), so ten at once (the pool's size) held
// every connection waiting for another and the API answered nobody again until it restarted. Now each is answered, no
// connection is left in a transaction, and the next request is served at once; the pool also gives up waiting after 10 s.
import { check, cleanupLeftovers, deleteAccount, finish, http, query, signUp } from './helpers.mjs'

const P = 'it-invpool'
await cleanupLeftovers(P)
const N = 30
const O = await signUp(P, 'owner', 'Lee Lecturer')
const people = []
for (let i = 0; i < N; i += 10) people.push(...await Promise.all(Array.from({ length: Math.min(10, N - i) }, (_, j) => signUp(P, `p${i + j}`, `Student ${i + j}`, { host: false }))))
const servers = []
let healthy = true
const within = (p, ms, what) => Promise.race([p, new Promise((r) => setTimeout(() => r(what), ms))])
try {
  for (const kind of ['invite', 'vanity']) {
    const S = (await http(O.cookie, 'POST', '/api/servers', { name: `Lecture ${kind}` })).json.server.id
    servers.push(S)
    let code
    if (kind === 'vanity') {
      // (a vanity link is a plan's: the instance's default plan gives it here; a lane without it says so)
      const v = await http(O.cookie, 'PUT', `/api/servers/${S}/invites/vanity`, { slug: `lecture${Date.now() % 1_000_000}` })
      if (v.status !== 200) { console.log(`(no vanity link on this instance: ${v.status}; that half is skipped)`); continue }
      code = v.json?.vanity?.slug
    } else code = (await http(O.cookie, 'POST', `/api/servers/${S}/invites`, {})).json.invite.code
    const t0 = Date.now()
    const answers = await Promise.all(people.map((u) => within(http(u.cookie, 'POST', `/api/invites/${code}/accept`).then((r) => r.status), 15_000, 'no answer')))
    const took = Date.now() - t0
    // (a join's own work after its answer may be between two statements of a transaction for a moment: a held pool stays so)
    const inTransaction = async () => (await query(`select count(*)::int n from pg_stat_activity where datname = current_database() and state = 'idle in transaction'`))[0].n
    let stuck = await inTransaction()
    for (let i = 0; stuck && i < 20; i++) { await new Promise((r) => setTimeout(r, 250)); stuck = await inTransaction() }
    const next = await within(http(O.cookie, 'GET', '/api/servers').then((r) => r.status), 5_000, 'no answer')
    if (next !== 200) healthy = false
    console.log(`  ${kind}: ${N} accepts at once answered in ${took} ms; connections left in a transaction ${stuck}; the next request ${next}`)
    check(`${kind}: ${N} people accepting at once are each let in`, Array(N).fill(200), answers)
    check(`${kind}: …no connection is left waiting in a transaction, and the next request is answered`, [0, 200], [stuck, next])
    if (!healthy) break
    check(`${kind}: …and all ${N} are members`, N, (await query(`select count(*)::int n from server_members where server_id = $1 and user_id <> $2`, [S, O.id]))[0].n)
  }
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  // (an API whose pool is held answers nothing more: its accounts are left for the next run's cleanup, and it needs a restart)
  if (!healthy) { console.log('(the API stopped answering: restart it; this run\'s accounts are left for cleanupLeftovers)'); await finish() }
  for (const S of servers) await http(O.cookie, 'DELETE', `/api/servers/${S}`)
  for (const u of [O, ...people]) await deleteAccount(u)
}
await finish()
