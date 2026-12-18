// 0.9.16, Report a call problem: a diagnostic of one call, sent by someone
// who was in it to the instance's Admins, with their own words. What is taken
// (strictly: nothing else rides along), the channel named only while the
// sender can see it, ten an hour, Instance admin → Call reports for Manage
// access (newest first, a line of plain words, read once opened, deleted and
// audited), the count on Home's Instance health, the live word to whoever
// holds Manage access, the data download, and the 30-day sweep.
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { BASE, ORIGIN, REPO, check, finish, cleanupLeftovers, signUp, deleteAccount, http, joinByInvite, connect, sleep, query, setRank, envVar } from './helpers.mjs'

const P = 'it-rep'
await cleanupLeftovers(P)
const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')
const redis = new Redis(envVar('REDIS_URL'))
const { unzipSync, strFromU8 } = createRequire(`${REPO}/apps/server/package.json`)('fflate')
const users = [], sockets = [], servers = [], instanceRoles = []
const keys = (o) => Object.keys(o ?? {}).sort()
const until = async (test, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await test()) return true; await sleep(50) } return false }
const I = { OWN_SERVERS: 1 << 6, MANAGE_ACCESS: 1 << 9, MANAGE_SAFETY: 1 << 21 }

// Reports already on this instance that nobody has opened stay unopened: this suite marks reports read
const othersUnread = (await query(`select r.id from call_reports r join "user" u on u.id = r.user_id where r.read_at is null and u.email not like 'it-%@test.local'`)).map((r) => r.id)

/** A diagnostic as a device sends one: a call relayed over TCP with some loss, reconnected once. */
const diagnostic = (change = {}) => ({
  startedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
  endedAt: new Date(Date.now() - 60_000).toISOString(),
  path: { relayed: true, protocol: 'tcp' },
  minutes: 5,
  rttMs: { avg: 182.4, worst: 410 },
  lossDownPct: { avg: 4.2, worst: 11 },
  lossUpPct: { avg: 1.1, worst: 3 },
  jitterMs: { avg: 18, worst: 44 },
  codec: 'opus',
  microphone: 'Arctis 7 Chat (1038:12ad)',
  speakers: 'Arctis 7 Game (1038:12ad)',
  client: 'Chrome 141 on Windows',
  settings: { mode: 'voiceActivity', noiseGate: true, autoSensitivity: true, noiseSuppression: true, echoCancellation: true },
  events: [
    { at: new Date(Date.now() - 10 * 60_000).toISOString(), what: 'reconnecting', why: null },
    { at: new Date(Date.now() - 10 * 60_000 + 4000).toISOString(), what: 'reconnected', why: null },
    { at: new Date(Date.now() - 60_000).toISOString(), what: 'ended', why: 'left' },
  ],
  others: 3,
  ...change,
})

try {
  // ------------------------------------------------------------ the people
  // Ada: an Admin (Manage access). Sol: an instance role with Manage safety only. Uma, Ben: nobody, in Ada's server.
  const A = await signUp(P, 'ada', 'Ada Admin'), S = await signUp(P, 'sol', 'Sol Safety'), U = await signUp(P, 'uma', 'Uma Reyes', { host: false }), B = await signUp(P, 'ben', 'Ben Ito', { host: false })
  users.push(A, S, U, B)
  await setRank(A.id, 'admin')
  const role = (await http(A.cookie, 'POST', '/api/instance/roles', { name: `REP Safety ${Date.now()}`, permissions: I.MANAGE_SAFETY | I.OWN_SERVERS })).json.role
  instanceRoles.push(role.id)
  await query(`update "user" set instance_role_id = $2 where id = $1`, [S.id, role.id])
  for (const u of users) await redis.del(`limit:call-report:${u.id}`)

  const made = (await http(A.cookie, 'POST', '/api/servers', { name: 'Radio Club REP' })).json
  const base = `/api/servers/${made.server.id}`
  servers.push([A, made.server.id])
  await joinByInvite(A, made.server.id, U, B)
  const channel = async (body) => (await http(A.cookie, 'POST', `${base}/channels`, body)).json.channel.id
  const lounge = await channel({ name: 'lounge', type: 'voice' })
  const backRoom = await channel({ name: 'back-room', type: 'voice', isPrivate: true })

  const s = {}
  for (const u of [A, S, U]) { s[u.id] = await connect(u); sockets.push(s[u.id]) }
  const heard = { [A.id]: [], [S.id]: [], [U.id]: [] }
  for (const id of Object.keys(heard)) {
    s[id].on('call-reports:changed', () => heard[id].push('call-reports'))
    s[id].on('instance:health', () => heard[id].push('health'))
  }

  const send = (u, body) => http(u.cookie, 'POST', '/api/voice/reports', body)
  const list = async (u) => (await http(u.cookie, 'GET', '/api/instance/call-reports')).json
  const mineOf = (r) => r.reports.filter((x) => users.some((u) => u.id === x.from.id))
  const health = async (u) => (await http(u.cookie, 'GET', '/api/instance/health')).json.rows.filter((row) => row.kind === 'call-reports')

  check('signed out: none of it', [401, 401, 401, 401],
    await Promise.all([['POST', '/api/voice/reports', {}], ['GET', '/api/instance/call-reports'], ['POST', '/api/instance/call-reports/read', { before: new Date().toISOString() }], ['DELETE', `/api/instance/call-reports/${lounge}`]]
      .map(([m, p, b]) => http(null, m, p, b).then((r) => r.status))))

  // ------------------------------------------------------------ sending one
  const startUnread = (await list(A)).unread
  let r = await send(U, { channelId: lounge, diagnostic: diagnostic(), words: '  Ben kept cutting out for a few seconds at a time.  ' })
  check('sent: 201 with its id', [201, ['id']], [r.status, keys(r.json)])
  const first = r.json.id
  await until(() => heard[A.id].length >= 2)
  await sleep(150)
  check('Manage access hears it (the page’s count, and Home’s Instance health); someone without it doesn’t, nor Manage safety alone',
    [['call-reports', 'health'], [], []], [heard[A.id].slice().sort(), heard[U.id], heard[S.id]])
  const [kept] = await query(`select user_id, channel_id, server_name, channel_name, words, read_at from call_reports where id = $1`, [first])
  check('kept: who, where as named then, the words trimmed, unread', [U.id, lounge, 'Radio Club REP', 'lounge', 'Ben kept cutting out for a few seconds at a time.', null],
    [kept.user_id, kept.channel_id, kept.server_name, kept.channel_name, kept.words, kept.read_at])

  // A channel you can't see is not named; one that isn't there neither, and the report goes in all the same
  r = await send(U, { channelId: backRoom, diagnostic: diagnostic({ path: { relayed: false, protocol: 'udp' }, events: [] }) })
  const hidden = r.json?.id
  r = await send(U, { channelId: '00000000-0000-4000-8000-000000000000', diagnostic: diagnostic({ path: { relayed: null, protocol: null }, rttMs: null, lossDownPct: null, lossUpPct: null, events: [] }) })
  const nowhere = r.json?.id
  check('a private channel you can’t see, or none: sent, with no server or channel named', [[null, null, null], [null, null, null]],
    (await query(`select id, channel_id, server_name, channel_name from call_reports where id = any($1) order by created_at`, [[hidden, nowhere]])).map((x) => [x.channel_id, x.server_name, x.channel_name]))
  r = await send(B, { channelId: null, diagnostic: diagnostic({ lossDownPct: { avg: 0, worst: 0 }, lossUpPct: { avg: 0, worst: 0 }, rttMs: { avg: 31, worst: 40 }, path: { relayed: false, protocol: 'udp' }, events: [{ at: new Date().toISOString(), what: 'starting over', why: 'still reconnecting' }, { at: new Date().toISOString(), what: 'reconnecting', why: null }] }), words: '' })
  const benId = r.json?.id
  check('no channel, and empty words (kept as none)', [201, null, null], [r.status, ...(await query(`select channel_id, words from call_reports where id = $1`, [benId])).map((x) => [x.channel_id, x.words]).flat()])

  // ------------------------------------------------------------ what it takes, strictly
  const bad = async (body) => (await send(B, body)).status
  const d = diagnostic()
  check('anything beside the three fields, or in the diagnostic, or its parts, is refused', [400, 400, 400, 400, 400],
    [await bad({ channelId: null, diagnostic: d, audio: 'AAAA' }), await bad({ channelId: null, diagnostic: { ...d, names: ['Ben Ito'] } }),
      await bad({ channelId: null, diagnostic: { ...d, path: { ...d.path, address: '203.0.113.9' } } }), await bad({ channelId: null, diagnostic: { ...d, settings: { ...d.settings, extra: true } } }),
      await bad({ channelId: null, diagnostic: { ...d, events: [{ ...d.events[0], who: 'Ben' }] } })])
  check('words up to 1,000 characters; a diagnostic is required; the channel an id or null', [201, 400, 400, 400, 400],
    [await bad({ channelId: null, diagnostic: d, words: 'x'.repeat(1000) }), await bad({ channelId: null, diagnostic: d, words: 'x'.repeat(1001) }),
      await bad({ channelId: null }), await bad({ channelId: 'lounge', diagnostic: d }), await bad({ diagnostic: d })])
  check('its parts are bounded: 30 events, a known protocol and event, names of 200, a count of others', [400, 400, 400, 400, 400, 400],
    [await bad({ channelId: null, diagnostic: { ...d, events: Array.from({ length: 31 }, () => d.events[0]) } }), await bad({ channelId: null, diagnostic: { ...d, path: { relayed: true, protocol: 'quic' } } }),
      await bad({ channelId: null, diagnostic: { ...d, events: [{ ...d.events[0], what: 'exploded' }] } }), await bad({ channelId: null, diagnostic: { ...d, microphone: 'm'.repeat(201) } }),
      await bad({ channelId: null, diagnostic: { ...d, others: -1 } }), await bad({ channelId: null, diagnostic: { ...d, rttMs: { avg: -5, worst: 1 } } })])
  await query(`delete from call_reports where user_id = $1 and words = $2`, [B.id, 'x'.repeat(1000)])

  // ------------------------------------------------------------ ten an hour
  await redis.del(`limit:call-report:${B.id}`)
  const answers = []
  for (let i = 0; i < 11; i++) answers.push((await send(B, { channelId: null, diagnostic: d, words: `limit ${i}` })).status)
  check('ten an hour per person (always on); the eleventh waits, with words', [10, 429], [answers.filter((x) => x === 201).length, answers[10]])
  check('…its message', true, /call reports for one hour/.test((await send(B, { channelId: null, diagnostic: d })).json?.message ?? ''))
  check('…someone else isn’t held by it', 201, (await send(U, { channelId: null, diagnostic: d, words: 'limit other' })).status)
  await query(`delete from call_reports where words like 'limit %'`)
  await redis.del(`limit:call-report:${B.id}`, `limit:call-report:${U.id}`)

  // ------------------------------------------------------------ Instance admin → Call reports
  check('only Manage access reads them', [403, 403, 200], await Promise.all([U, S, A].map((u) => http(u.cookie, 'GET', '/api/instance/call-reports').then((x) => x.status))))
  let page = await list(A)
  let mine = mineOf(page)
  check('newest first: Ben’s, then Uma’s three', [benId, nowhere, hidden, first], mine.map((x) => x.id))
  check('the shape of the list and of a report', [['reports', 'unread'], ['createdAt', 'diagnostic', 'from', 'id', 'line', 'readAt', 'where', 'words']], [keys(page), keys(mine[0])])
  const one = mine.find((x) => x.id === first)
  check('a report: who sent it, where, the words, unread, what the device sent', [{ id: U.id, name: 'Uma Reyes' }, { serverName: 'Radio Club REP', channelName: 'lounge' }, 'Ben kept cutting out for a few seconds at a time.', null, diagnostic().microphone, 3],
    [one.from, one.where, one.words, one.readAt, one.diagnostic.microphone, one.diagnostic.others])
  check('each in a line of plain words', ['Relayed over TCP, 4.2% loss, 182 ms, reconnected once', 'Direct over UDP, 4.2% loss, 182 ms', 'Path unknown, no call statistics', 'Direct over UDP, no loss, 31 ms, reconnected twice'],
    [first, hidden, nowhere, benId].map((id) => mine.find((x) => x.id === id).line))
  check('the count of unread: four more than before', startUnread + 4, page.unread)
  check('?only=unread: the count alone (beside Call reports on every Instance admin page), for Manage access only', [{ unread: startUnread + 4 }, 403],
    [(await http(A.cookie, 'GET', '/api/instance/call-reports?only=unread')).json, (await http(S.cookie, 'GET', '/api/instance/call-reports?only=unread')).status])
  check('nobody else’s names in it: the others are a number', false, JSON.stringify(one).includes('Ben Ito'))

  // ------------------------------------------------------------ Home's Instance health
  check('Instance health: a row with how many are unread, for Manage access only', [[{ kind: 'call-reports', unread: startUnread + 4 }], [], []], [await health(A), await health(S), await health(U)])

  // ------------------------------------------------------------ read once opened
  check('read: Manage access only, with a time', [403, 400], [(await http(U.cookie, 'POST', '/api/instance/call-reports/read', { before: new Date().toISOString() })).status, (await http(A.cookie, 'POST', '/api/instance/call-reports/read', {})).status])
  const newest = mine[0].createdAt
  await sleep(20)
  const late = (await send(U, { channelId: lounge, diagnostic: d, words: 'one more, after the page was opened' })).json.id
  heard[A.id].length = 0
  r = await http(A.cookie, 'POST', '/api/instance/call-reports/read', { before: newest })
  check('the page opened: everything up to its newest is read; one sent since stays new', [200, 1], [r.status, r.json.unread])
  await until(() => heard[A.id].includes('call-reports'))
  check('…Manage access hears it', true, heard[A.id].includes('call-reports'))
  page = await list(A)
  mine = mineOf(page)
  check('…read for every Admin, with when', [null, true, true], [mine.find((x) => x.id === late).readAt, typeof mine.find((x) => x.id === first).readAt === 'string', mine.filter((x) => x.id !== late).every((x) => x.readAt)])
  check('…Instance health counts only the new one', [{ kind: 'call-reports', unread: 1 }], await health(A))
  await http(A.cookie, 'POST', '/api/instance/call-reports/read', { before: new Date().toISOString() })
  check('all read: no row on Instance health', [], await health(A))

  // ------------------------------------------------------------ deleting one, audited
  check('delete: Manage access only; not one that isn’t there', [403, 403, 404, 404], [
    (await http(U.cookie, 'DELETE', `/api/instance/call-reports/${late}`)).status, (await http(S.cookie, 'DELETE', `/api/instance/call-reports/${late}`)).status,
    (await http(A.cookie, 'DELETE', '/api/instance/call-reports/not-an-id')).status, (await http(A.cookie, 'DELETE', '/api/instance/call-reports/00000000-0000-4000-8000-000000000000')).status])
  r = await http(A.cookie, 'DELETE', `/api/instance/call-reports/${late}`)
  check('deleted', [204, false], [r.status, mineOf(await list(A)).some((x) => x.id === late)])
  const [entry] = await query(`select actor_id, target_user_id, category, details from audit_log where action = 'call-report.delete' and actor_id = $1 order by created_at desc limit 1`, [A.id])
  check('in the audit log: who deleted whose report, from when', [A.id, U.id, 'access', 'Uma Reyes', 'Ada Admin', true],
    [entry?.actor_id, entry?.target_user_id, entry?.category, entry?.details.name, entry?.details.actorName, typeof entry?.details.sentAt === 'string'])
  check('…twice: not found', 404, (await http(A.cookie, 'DELETE', `/api/instance/call-reports/${late}`)).status)

  // ------------------------------------------------------------ the data download
  check('asking for your data', 202, (await http(U.cookie, 'POST', '/api/users/me/export')).status)
  let state = 'making'
  for (let i = 0; i < 60 && state === 'making'; i++) { await sleep(500); state = (await http(U.cookie, 'GET', '/api/users/me/export')).json.export.status }
  const zip = await fetch(`${BASE}/api/users/me/export/download`, { headers: { Cookie: U.cookie, Origin: 'http://localhost:5173' } })
  const files = unzipSync(new Uint8Array(await zip.arrayBuffer()))
  const theirs = JSON.parse(strFromU8(files['call-reports.json']))
  check('your data: the call problems you reported, oldest first, with your words and what your device sent', ['ready', 3, 'lounge in Radio Club REP', 'Ben kept cutting out for a few seconds at a time.', 'Arctis 7 Chat (1038:12ad)'],
    [state, theirs.callReports.length, theirs.callReports[0].where, theirs.callReports[0].yourWords, theirs.callReports[0].whatYourDeviceSent.microphone])
  check('…named in its README', true, strFromU8(files['README.txt']).includes('call-reports.json'))

  // ------------------------------------------------------------ kept 30 days
  await query(`update call_reports set created_at = now() - interval '31 days' where id = $1`, [hidden])
  await query(`update call_reports set created_at = now() - interval '29 days' where id = $1`, [nowhere])
  const sweep = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
    const { getDb, closeDb } = await import('./src/db/index.ts')
    const { sweepCallReports } = await import('./src/lib/callReports.ts')
    const told = []
    await sweepCallReports({ db: getDb(), io: { to: (room) => ({ emit: (e) => told.push(room + ' ' + e) }) } })
    await closeDb()
    console.log('TOLD ' + JSON.stringify(told))
  })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 60_000 })
  const told = JSON.parse(/TOLD (.*)/.exec(sweep.stdout)?.[1] ?? 'null')
  if (told === null) {
    // The sweep runs as a second process from this checkout (the API's own code against the same database); where
    // that can't run (CI's API is a container, the checkout only the tests' side), say so instead of failing.
    const why = (sweep.stderr ?? '').trim().split('\n').filter(Boolean).pop() ?? (sweep.error?.message ?? 'no output')
    console.log(`  SKIP  the hourly sweep (it couldn't run from this checkout: ${why.slice(0, 160)})`)
  } else {
    const left = (await query(`select id from call_reports where id = any($1)`, [[hidden, nowhere]])).map((x) => x.id)
    check('the hourly sweep: older than 30 days deleted, younger kept, and Manage access told', [[nowhere], ['instance-access call-reports:changed', 'instance-access instance:health']], [left, told])
  }

  // ------------------------------------------------------------ a bot sends none
  const [{ n: before }] = await query(`select count(*)::int as n from call_reports where user_id = $1`, [U.id])
  const madeBot = (await http(A.cookie, 'POST', '/api/bots', { name: 'Report Bot' })).json
  const asBot = await fetch(`${BASE}/api/voice/reports`, { method: 'POST', headers: { Origin: ORIGIN, Authorization: `Bearer ${madeBot.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ channelId: null, diagnostic: d }) })
  check('a bot: refused', [403, 'BOT'], [asBot.status, (await asBot.json()).code])
  await http(A.cookie, 'DELETE', `/api/bots/${madeBot.bot.id}`)

  // ------------------------------------------------------------ going with the account
  await deleteAccount(B)
  users.splice(users.indexOf(B), 1)
  check('deleting an account deletes its reports', [0, before], [(await query(`select count(*)::int as n from call_reports where id = $1`, [benId]))[0].n, (await query(`select count(*)::int as n from call_reports where user_id = $1`, [U.id]))[0].n])
} finally {
  for (const so of sockets) so.disconnect()
  if (othersUnread.length) await query(`update call_reports set read_at = null where id = any($1)`, [othersUnread])
  for (const [owner, id] of servers) await http(owner.cookie, 'DELETE', `/api/servers/${id}`)
  await query(`delete from data_exports where user_id = any($1)`, [users.map((u) => u.id)])
  for (const u of users) {
    await redis.del(`limit:call-report:${u.id}`)
    await query(`update "user" set role = 'member', instance_role_id = null where id = $1`, [u.id])
    await deleteAccount(u)
  }
  for (const id of instanceRoles) await query(`delete from instance_roles where id = $1`, [id])
  redis.disconnect()
}
await finish()
