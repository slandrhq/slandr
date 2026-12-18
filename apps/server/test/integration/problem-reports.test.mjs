// 0.9.19, part eleven, Report a problem: the person's words, a few technical details their device gathered and their
// last actions as kinds, sent to the instance's Admins. What is taken (strictly: nothing else rides along, every part
// bounded), the details scrubbed again by the server (tokens, emails, addresses, codes, a route's ids), ten an hour,
// Instance admin → Problem reports for Manage access (newest first, read once opened, deleted and audited), the count
// on Home's Instance health, the live word to whoever holds Manage access, the data download, the 30-day sweep (the
// daily retention sweep), a bot sends none, and deleting the account deletes them.
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { BASE, ORIGIN, REPO, check, finish, cleanupLeftovers, signUp, deleteAccount, http, connect, sleep, query, setRank, envVar } from './helpers.mjs'

const P = 'it-p11'
await cleanupLeftovers(P)
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const { unzipSync, strFromU8 } = createRequire(`${REPO}/apps/server/package.json`)('fflate')
const users = [], sockets = [], instanceRoles = []
const keys = (o) => Object.keys(o ?? {}).sort()
// Keys in one order, as jsonb hands them back in its own
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v
const until = async (test, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await test()) return true; await sleep(50) } return false }
const I = { OWN_SERVERS: 1 << 6, MANAGE_ACCESS: 1 << 9, MANAGE_SAFETY: 1 << 21 }

// Reports already on this instance that nobody has opened stay unopened: this suite marks reports read
const othersUnread = (await query(`select r.id from problem_reports r join "user" u on u.id = r.user_id where r.read_at is null and u.email not like 'it-%@test.local'`)).map((r) => r.id)

const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString()
/** Details as a device sends them, already scrubbed by it. */
const details = (change = {}) => ({
  version: '0.9.19',
  client: 'Firefox 145 on Linux',
  screen: { width: 1080, height: 1920, scale: 1 },
  theme: 'dark',
  route: '/channels/:id/:id',
  page: 'channel',
  errors: [{ at: at(3), text: 'TypeError: can’t access property "id", channel is undefined' }],
  ...change,
})
const trail = (n = 3) => Array.from({ length: n }, (_, i) => ({ at: at(n - i), kind: ['channel', 'send', 'react'][i % 3], page: 'channel' }))

try {
  // ------------------------------------------------------------ the people
  // Ada: an Admin (Manage access). Sol: an instance role with Manage safety only. Uma, Ben: nobody.
  const A = await signUp(P, 'ada', 'Ada Admin'), S = await signUp(P, 'sol', 'Sol Safety'), U = await signUp(P, 'uma', 'Uma Reyes', { host: false }), B = await signUp(P, 'ben', 'Ben Ito', { host: false })
  users.push(A, S, U, B)
  await setRank(A.id, 'admin')
  const role = (await http(A.cookie, 'POST', '/api/instance/roles', { name: `P11 Safety ${Date.now()}`, permissions: I.MANAGE_SAFETY | I.OWN_SERVERS })).json.role
  instanceRoles.push(role.id)
  await query(`update "user" set instance_role_id = $2 where id = $1`, [S.id, role.id])
  for (const u of users) await redis.del(`limit:problem-report:${u.id}`)

  const s = {}
  for (const u of [A, S, U]) { s[u.id] = await connect(u); sockets.push(s[u.id]) }
  const heard = { [A.id]: [], [S.id]: [], [U.id]: [] }
  for (const id of Object.keys(heard)) {
    s[id].on('problem-reports:changed', () => heard[id].push('problem-reports'))
    s[id].on('instance:health', () => heard[id].push('health'))
  }

  const send = (u, body) => http(u.cookie, 'POST', '/api/problem-reports', body)
  const list = async (u) => (await http(u.cookie, 'GET', '/api/instance/problem-reports')).json
  const mineOf = (r) => r.reports.filter((x) => users.some((u) => u.id === x.from.id))
  const health = async (u) => (await http(u.cookie, 'GET', '/api/instance/health')).json.rows.filter((row) => row.kind === 'problem-reports')

  check('signed out: none of it', [401, 401, 401, 401],
    await Promise.all([['POST', '/api/problem-reports', {}], ['GET', '/api/instance/problem-reports'], ['POST', '/api/instance/problem-reports/read', { before: new Date().toISOString() }], ['DELETE', `/api/instance/problem-reports/${crypto.randomUUID()}`]]
      .map(([m, p, b]) => http(null, m, p, b).then((r) => r.status))))

  // ------------------------------------------------------------ sending one
  const startUnread = (await list(A)).unread
  const sent = { details: details(), trail: trail() }
  let r = await send(U, { words: '  The channel list went blank after I pressed Send.  ', ...sent })
  check('sent: 201 with its id', [201, ['id']], [r.status, keys(r.json)])
  const first = r.json.id
  await until(() => heard[A.id].length >= 2)
  await sleep(150)
  check('Manage access hears it (the page’s count, and Home’s Instance health); someone without it doesn’t, nor Manage safety alone',
    [['health', 'problem-reports'], [], []], [heard[A.id].slice().sort(), heard[U.id], heard[S.id]])
  const [kept] = await query(`select user_id, words, details, trail, read_at from problem_reports where id = $1`, [first])
  // (the trail's times to the minute since 0.9.19, part twelve)
  const minute = (iso) => new Date(Math.floor(Date.parse(iso) / 60_000) * 60_000).toISOString()
  check('kept: who, the words trimmed, the details as sent, the trail with its times to the minute, unread', [U.id, 'The channel list went blank after I pressed Send.', sorted(sent.details), sorted(sent.trail.map((t) => ({ ...t, at: minute(t.at) }))), null],
    [kept.user_id, kept.words, sorted(kept.details), sorted(kept.trail), kept.read_at])

  // ------------------------------------------------------------ scrubbed again by the server
  const dirty = details({
    client: 'Chrome 141 on Windows (signed in as uma@example.com)',
    route: '/s/radio-club/invite?code=ab12',
    theme: 'Papyrus token=abcdef1234567890',
    errors: [
      { at: at(2), text: 'GET /api/invites/Zx81kQ failed: Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc for uma@example.com from 203.0.113.77' },
      { at: at(1), text: 'fetch https://chat.example.com/api/messages?before=2026&token=s3cr3t failed' },
    ],
  })
  r = await send(U, { words: 'Scrub test.', details: dirty, trail: [] })
  const scrubbed = (await query(`select details from problem_reports where id = $1`, [r.json?.id]))[0]?.details
  const asText = JSON.stringify(scrubbed)
  check('the server scrubs the details again: no email, token, code, query or full address is kept', [201, false, false, false, false, false, false],
    [r.status, asText.includes('uma@example.com'), asText.includes('eyJhbGci'), asText.includes('Zx81kQ'), asText.includes('s3cr3t'), asText.includes('203.0.113.77'), asText.includes('abcdef1234567890')])
  check('…the route keeps only the app’s own words: a slug and a code are :id', '/s/:id/:id', scrubbed?.route)
  check('…and what it leaves reads the same as Recent errors would', ['GET /api/invites/‹code› failed', '203.0.113.0/24', '‹email›'],
    [scrubbed?.errors[0].text.slice(0, 'GET /api/invites/‹code› failed'.length), /203\.0\.113\.0\/24/.exec(scrubbed?.errors[0].text ?? '')?.[0], /‹email›/.exec(scrubbed?.client ?? '')?.[0]])
  const scrubId = r.json?.id
  // 0.9.19, part twelve: an address's host and every long id go too, and the trail's times are kept to the minute
  r = await send(U, { words: 'Ids test.', details: details({ errors: [{ at: at(1), text: 'GET https://chat.example.com/api/servers/0b8c1f2a-1111-4222-8333-944445555666/badges/k3j29dk20slq failed' }] }),
    trail: [{ at: '2026-10-26T09:41:37.512Z', kind: 'send', page: 'channel' }] })
  const [ids] = await query(`select details, trail from problem_reports where id = $1`, [r.json?.id])
  check('…an address’s host goes and its path is a route; a UUID and a long id are ‹id›; the trail’s times to the minute', [201, 'GET ‹host›/api/servers/:id/badges/:id failed', '2026-10-26T09:41:00.000Z'],
    [r.status, ids?.details?.errors?.[0]?.text, ids?.trail?.[0]?.at])
  await query(`delete from problem_reports where id = $1`, [r.json?.id])

  // ------------------------------------------------------------ what it takes, strictly
  const bad = async (body) => (await send(B, body)).status
  const d = details(), t = trail()
  check('anything beside the three fields, or in the details, or a trail entry, is refused', [400, 400, 400, 400, 400],
    [await bad({ words: 'x', details: d, trail: t, screenshot: 'AAAA' }), await bad({ words: 'x', details: { ...d, email: 'ben@example.com' }, trail: t }),
      await bad({ words: 'x', details: { ...d, screen: { ...d.screen, dpi: 96 } }, trail: t }), await bad({ words: 'x', details: { ...d, errors: [{ ...d.errors[0], stack: 'at x' }] }, trail: t }),
      await bad({ words: 'x', details: d, trail: [{ ...t[0], channelId: crypto.randomUUID() }] })])
  {
    // (0.10.0 E3-1: which curves the page's encryption used, once it was loaded)
    const sentCurves = await send(B, { words: 'Curves test.', details: details({ curves: 'noble' }), trail: [] })
    const kept = (await query(`select details from problem_reports where id = $1`, [sentCurves.json?.id]))[0]?.details
    check('the encryption curves ride along when the page loaded encryption, kept as sent; nothing else is taken there', [201, 'noble', 400, 400],
      [sentCurves.status, kept?.curves, await bad({ words: 'x', details: { ...d, curves: 'openssl' }, trail: t }), await bad({ words: 'x', details: { ...d, curves: '' }, trail: t })])
    await query(`delete from problem_reports where id = $1`, [sentCurves.json?.id])
  }
  check('words: required, up to 2,000 characters', [201, 400, 400, 400],
    [await bad({ words: 'x'.repeat(2000), details: d, trail: t }), await bad({ words: 'x'.repeat(2001), details: d, trail: t }), await bad({ words: '   ', details: d, trail: t }), await bad({ details: d, trail: t })])
  check('the trail: at most 20 entries, of the fixed kinds and pages only', [201, 400, 400, 400],
    [await bad({ words: 'x'.repeat(2000), details: d, trail: trail(20) }), await bad({ words: 'x', details: d, trail: trail(21) }),
      await bad({ words: 'x', details: d, trail: [{ ...t[0], kind: 'typed a message' }] }), await bad({ words: 'x', details: d, trail: [{ ...t[0], page: '#general' }] })])
  check('the details are bounded: five errors of 500, a version of 40, an app of 200, a route of 200, a known page, a window’s numbers', [201, 400, 400, 400, 400, 400, 400, 400],
    [await bad({ words: 'x'.repeat(2000), details: { ...d, errors: Array.from({ length: 5 }, () => ({ at: at(1), text: 'e'.repeat(500) })) }, trail: t }),
      await bad({ words: 'x', details: { ...d, errors: Array.from({ length: 6 }, () => d.errors[0]) }, trail: t }), await bad({ words: 'x', details: { ...d, errors: [{ at: at(1), text: 'e'.repeat(501) }] }, trail: t }),
      await bad({ words: 'x', details: { ...d, version: 'v'.repeat(41) }, trail: t }), await bad({ words: 'x', details: { ...d, client: 'c'.repeat(201) }, trail: t }),
      await bad({ words: 'x', details: { ...d, route: '/'.repeat(201) }, trail: t }), await bad({ words: 'x', details: { ...d, page: 'secret page' }, trail: t }),
      await bad({ words: 'x', details: { ...d, screen: { width: -1, height: 10, scale: 1 } }, trail: t })])
  await query(`delete from problem_reports where user_id = $1 and words = $2`, [B.id, 'x'.repeat(2000)])

  // ------------------------------------------------------------ ten an hour
  await redis.del(`limit:problem-report:${B.id}`)
  const answers = []
  for (let i = 0; i < 11; i++) answers.push((await send(B, { words: `limit ${i}`, details: d, trail: t })).status)
  check('ten an hour per person (always on); the eleventh waits, with words', [10, 429], [answers.filter((x) => x === 201).length, answers[10]])
  check('…its message', true, /problem reports for one hour/.test((await send(B, { words: 'again', details: d, trail: t })).json?.message ?? ''))
  check('…someone else isn’t held by it', 201, (await send(U, { words: 'limit other', details: d, trail: t })).status)
  await query(`delete from problem_reports where words like 'limit %'`)
  await redis.del(`limit:problem-report:${B.id}`, `limit:problem-report:${U.id}`)
  r = await send(B, { words: 'Ben’s: the emoji picker is empty.', details: details({ page: 'conversation', route: '/dms/:id', errors: [] }), trail: [] })
  const benId = r.json?.id

  // ------------------------------------------------------------ Instance admin → Problem reports
  check('only Manage access reads them', [403, 403, 200], await Promise.all([U, S, A].map((u) => http(u.cookie, 'GET', '/api/instance/problem-reports').then((x) => x.status))))
  let page = await list(A)
  let mine = mineOf(page)
  check('newest first: Ben’s, then Uma’s two', [benId, scrubId, first], mine.map((x) => x.id))
  check('the shape of the list and of a report', [['reports', 'unread'], ['createdAt', 'details', 'from', 'id', 'readAt', 'trail', 'words']], [keys(page), keys(mine[0])])
  const one = mine.find((x) => x.id === first)
  check('a report: who sent it, the words, unread, the details and the trail', [{ id: U.id, name: 'Uma Reyes' }, 'The channel list went blank after I pressed Send.', null, d.client, 3, 'send'],
    [one.from, one.words, one.readAt, one.details.client, one.trail.length, one.trail[1].kind])
  check('the count of unread: three more than before', startUnread + 3, page.unread)
  check('?only=unread: the count alone, for Manage access only', [{ unread: startUnread + 3 }, 403],
    [(await http(A.cookie, 'GET', '/api/instance/problem-reports?only=unread')).json, (await http(S.cookie, 'GET', '/api/instance/problem-reports?only=unread')).status])

  // ------------------------------------------------------------ Home's Instance health
  check('Instance health: a row with how many are unread, for Manage access only', [[{ kind: 'problem-reports', unread: startUnread + 3 }], [], []], [await health(A), await health(S), await health(U)])

  // ------------------------------------------------------------ read once opened
  check('read: Manage access only, with a time', [403, 400], [(await http(U.cookie, 'POST', '/api/instance/problem-reports/read', { before: new Date().toISOString() })).status, (await http(A.cookie, 'POST', '/api/instance/problem-reports/read', {})).status])
  const newest = mine[0].createdAt
  await sleep(20)
  const late = (await send(U, { words: 'one more, after the page was opened', details: d, trail: t })).json.id
  heard[A.id].length = 0
  r = await http(A.cookie, 'POST', '/api/instance/problem-reports/read', { before: newest })
  check('the page opened: everything up to its newest is read; one sent since stays new', [200, 1], [r.status, r.json.unread])
  await until(() => heard[A.id].includes('problem-reports'))
  check('…Manage access hears it', true, heard[A.id].includes('problem-reports'))
  page = await list(A)
  mine = mineOf(page)
  check('…read for every Admin, with when', [null, true], [mine.find((x) => x.id === late).readAt, mine.filter((x) => x.id !== late).every((x) => typeof x.readAt === 'string')])
  check('…Instance health counts only the new one', [{ kind: 'problem-reports', unread: 1 }], await health(A))
  await http(A.cookie, 'POST', '/api/instance/problem-reports/read', { before: new Date().toISOString() })
  check('all read: no row on Instance health', [], await health(A))

  // ------------------------------------------------------------ deleting one, audited
  check('delete: Manage access only; not one that isn’t there', [403, 403, 404, 404], [
    (await http(U.cookie, 'DELETE', `/api/instance/problem-reports/${late}`)).status, (await http(S.cookie, 'DELETE', `/api/instance/problem-reports/${late}`)).status,
    (await http(A.cookie, 'DELETE', '/api/instance/problem-reports/not-an-id')).status, (await http(A.cookie, 'DELETE', '/api/instance/problem-reports/00000000-0000-4000-8000-000000000000')).status])
  r = await http(A.cookie, 'DELETE', `/api/instance/problem-reports/${late}`)
  check('deleted', [204, false], [r.status, mineOf(await list(A)).some((x) => x.id === late)])
  const [entry] = await query(`select actor_id, target_user_id, category, details from audit_log where action = 'problem-report.delete' and actor_id = $1 order by created_at desc limit 1`, [A.id])
  check('in the audit log: who deleted whose report, from when', [A.id, U.id, 'access', 'Uma Reyes', true],
    [entry?.actor_id, entry?.target_user_id, entry?.category, entry?.details.name, typeof entry?.details.sentAt === 'string'])
  check('…twice: not found', 404, (await http(A.cookie, 'DELETE', `/api/instance/problem-reports/${late}`)).status)

  // ------------------------------------------------------------ the data download
  check('asking for your data', 202, (await http(U.cookie, 'POST', '/api/users/me/export')).status)
  let state = 'making'
  for (let i = 0; i < 60 && state === 'making'; i++) { await sleep(500); state = (await http(U.cookie, 'GET', '/api/users/me/export')).json.export.status }
  const zip = await fetch(`${BASE}/api/users/me/export/download`, { headers: { Cookie: U.cookie, Origin: ORIGIN } })
  const files = unzipSync(new Uint8Array(await zip.arrayBuffer()))
  const theirs = files['problem-reports.json'] ? JSON.parse(strFromU8(files['problem-reports.json'])) : null
  check('your data: the problems you reported, oldest first, with your words, the details and the trail your device sent',
    ['ready', 2, 'The channel list went blank after I pressed Send.', 'Firefox 145 on Linux', 3, ['at', 'kind', 'page']],
    [state, theirs?.problemReports.length, theirs?.problemReports[0].yourWords, theirs?.problemReports[0].whatYourDeviceSent.client, theirs?.problemReports[0].whatYouDidBefore.length, keys(theirs?.problemReports[0].whatYouDidBefore[0])])
  check('…named in its README', true, strFromU8(files['README.txt']).includes('problem-reports.json'))

  // ------------------------------------------------------------ kept 30 days (the daily retention sweep)
  await query(`update problem_reports set created_at = now() - interval '31 days' where id = $1`, [scrubId])
  await query(`update problem_reports set created_at = now() - interval '29 days' where id = $1`, [first])
  const sweep = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
    const { getDb, closeDb } = await import('./src/db/index.ts')
    const { runRetention } = await import('./src/lib/retention.ts')
    const told = []
    const log = { info: () => {}, warn: (o) => console.error(o), error: (o) => console.error(o), debug: () => {} }
    const counts = await runRetention({ db: getDb(), log, io: { to: (room) => ({ emit: (e) => told.push(room + ' ' + e) }) } })
    await closeDb()
    console.log('RESULT ' + JSON.stringify({ counts, told }))
  })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 120_000 })
  const result = JSON.parse(/RESULT (.*)/.exec(sweep.stdout)?.[1] ?? 'null')
  if (result === null) {
    // The sweep runs as a second process from this checkout (the API's own code against the same database); where
    // that can't run (CI's API is a container, the checkout only the tests' side), say so instead of failing.
    const why = (sweep.stderr ?? '').trim().split('\n').filter(Boolean).pop() ?? (sweep.error?.message ?? 'no output')
    console.log(`  SKIP  the retention sweep (it couldn't run from this checkout: ${why.slice(0, 160)})`)
  } else if (result.counts === null) {
    console.log('  SKIP  the retention sweep (another process held its lock)')
  } else {
    const left = (await query(`select id from problem_reports where id = any($1)`, [[scrubId, first]])).map((x) => x.id)
    check('the daily sweep: older than 30 days deleted, younger kept, counted, and Manage access told', [[first], true, true, true],
      [left, result.counts.problemReports >= 1, result.told.includes('instance-access problem-reports:changed'), result.told.includes('instance-access instance:health')])
  }

  // ------------------------------------------------------------ a bot sends none
  const madeBot = (await http(A.cookie, 'POST', '/api/bots', { name: 'Problem Bot' })).json
  const asBot = await fetch(`${BASE}/api/problem-reports`, { method: 'POST', headers: { Origin: ORIGIN, Authorization: `Bearer ${madeBot.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ words: 'x', details: d, trail: t }) })
  check('a bot: refused', [403, 'BOT'], [asBot.status, (await asBot.json()).code])
  await http(A.cookie, 'DELETE', `/api/bots/${madeBot.bot.id}`)

  // ------------------------------------------------------------ going with the account
  const [{ n: before }] = await query(`select count(*)::int as n from problem_reports where user_id = $1`, [U.id])
  await deleteAccount(B)
  users.splice(users.indexOf(B), 1)
  check('deleting an account deletes its reports, and nobody else’s', [0, before], [(await query(`select count(*)::int as n from problem_reports where id = $1`, [benId]))[0].n, (await query(`select count(*)::int as n from problem_reports where user_id = $1`, [U.id]))[0].n])
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const so of sockets) so.disconnect()
  if (othersUnread.length) await query(`update problem_reports set read_at = null where id = any($1)`, [othersUnread])
  await query(`delete from data_exports where user_id = any($1)`, [users.map((u) => u.id)])
  for (const u of users) {
    await redis.del(`limit:problem-report:${u.id}`)
    await query(`update "user" set role = 'member', instance_role_id = null where id = $1`, [u.id])
    await deleteAccount(u)
  }
  for (const id of instanceRoles) await query(`delete from instance_roles where id = $1`, [id])
  redis.disconnect()
}
await finish()
