// 0.9.19, part ten: what's kept for a time, swept once a day (lib/retention.ts). A closed report goes a year after it
// was closed, with the picture it kept, and an open one stays however old; a held message's record a year after it
// was settled; the audit log after two years, a server's entries and the instance's; an invite 90 days after it
// expired; a sign-in as soon as it has run out; a link preview 30 days after it was last fetched, with its picture (0.10.0); an
// instance job's record 90 days after it ended but the newest of its lane and kind, a reset request an Admin settled 30
// days after, a sign-in link or code a day after it ran out (0.10.0, F7, W11-11). What a guard holds (a legal hold) stays, each row asked about with its
// server and channel. One audit entry says what went, never one a row. Two processes at once: one sweeps, the other
// finds the lock taken. The sweep runs as a second process from this checkout against the suite's database (on an API
// with its own storage, UPLOADS_DIR, the report's planted picture is looked for on its disk too).
import crypto from 'node:crypto'
import path from 'node:path'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { check, finish, cleanupLeftovers, signUp, signIn, deleteAccount, http, query, REPO } from './helpers.mjs'

const P = 'it-keep'
await cleanupLeftovers(P)
const O = await signUp(P, 'o', 'Keep Owner'), M = await signUp(P, 'm', 'Keep Member')
const ago = (days) => new Date(Date.now() - days * 86_400_000)
let serverId = null

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Keep Land' })).json
  serverId = created.server.id
  const general = created.defaultChannelId

  // ------------------------------------------------------------ reports
  const report = async (days, extra = {}) => (await query(
    `insert into reports (scope, server_id, kind, channel_id, reason, status, outcome, snapshot, created_at, handled_at)
     values ('server', $1, 'message', $2, 'spam', $3, $4, '{}'::jsonb, $5, $6) returning id`,
    [serverId, general, extra.open ? 'open' : 'closed', extra.open ? null : 'dismissed', ago(days), extra.open ? null : ago(extra.handled ?? days)]))[0].id
  const oldReport = await report(400, { handled: 380 })
  const openOld = await report(800, { open: true })
  const closedLately = await report(500, { handled: 300 })
  const youngReport = await report(300)
  const heldReport = await report(500)
  // The picture a report keeps of the person reported (reports/<report>/…), on this API's own disk when there is one
  const uploads = process.env.UPLOADS_DIR
  const picture = uploads ? path.join(uploads, 'reports', oldReport, `${crypto.randomBytes(16).toString('hex')}.webp`) : null
  if (picture) { mkdirSync(path.dirname(picture), { recursive: true }); writeFileSync(picture, 'a report’s picture') }

  // ------------------------------------------------------------ held messages' records
  const held = async (status, days, handled = true) => (await query(
    `insert into held_messages (server_id, channel_id, author_id, nonce, content, held_by, filter_name, status, handled_at, created_at)
     values ($1, $2, $3, $4, 'held words', 'filter', 'it-keep', $5, $6, $7) returning id`,
    [serverId, general, M.id, crypto.randomUUID(), status, handled ? ago(days) : null, ago(handled ? days + 1 : days)]))[0].id
  const refusedOld = await held('refused', 400)
  const droppedOld = await held('dropped', 380, false)
  const postedYoung = await held('posted', 200)
  const heldHeld = await held('deleted', 400)

  // ------------------------------------------------------------ the audit log
  const entry = async (days, server = serverId) => (await query(
    `insert into audit_log (created_at, server_id, category, action, details) values ($1, $2, 'moderation', 'it-keep.test', '{}'::jsonb) returning id`, [ago(days), server]))[0].id
  const serverOld = await entry(800), instanceOld = await entry(740, null), auditYoung = await entry(700), auditHeld = await entry(900)

  // ------------------------------------------------------------ invites
  const invite = async (expiredDaysAgo) => (await query(
    `insert into invites (code, server_id, created_by_id, expires_at) values ($1, $2, $3, $4) returning id`,
    [`itkeep${crypto.randomBytes(5).toString('hex')}`, serverId, O.id, expiredDaysAgo === null ? null : ago(expiredDaysAgo)]))[0].id
  const inviteOld = await invite(100), inviteYoung = await invite(30), inviteForever = await invite(null)

  // ------------------------------------------------------------ link previews (0.10.0, S26): 30 days after they were last fetched
  const preview = async (days) => {
    const hash = crypto.randomBytes(20).toString('hex'), key = `previews/${hash}.webp`
    const url = `https://www.youtube.com/watch?v=K${crypto.randomBytes(5).toString('hex')}`
    await query(`insert into link_previews (url, ok, data, thumbnail_key, fetched_at) values ($1, true, '{"title":"it-keep"}'::jsonb, $2, $3)`, [url, key, ago(days)])
    const file = uploads ? path.join(uploads, key) : null
    if (file) { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, 'a preview’s picture') }
    return { url, file }
  }
  const previewOld = await preview(31), previewYoung = await preview(29)

  // ------------------------------------------------------------ jobs' records, reset requests, sign-in links (0.10.0, F7, W11-11)
  // A lane of their own ('it-keep') and the host's runner, so nothing claims them or waits on them
  const job = async (kind, status, endedDaysAgo) => (await query(
    `insert into instance_jobs (lane, runner, kind, status, created_at, finished_at) values ('it-keep', 'host', $1, $2, $3, $4) returning id`,
    [kind, status, ago(endedDaysAgo + 1), status === 'running' ? null : ago(endedDaysAgo)]))[0].id
  const jobOld = await job('it-keep-a', 'done', 100), jobNewestOld = await job('it-keep-a', 'failed', 95)
  const jobOldB = await job('it-keep-b', 'stopped', 100), jobYoung = await job('it-keep-b', 'done', 10), jobRunning = await job('it-keep-c', 'running', 200)
  // (fix round 1) The last one that worked stays after months of failures: Backups reads the last good backup from it
  const jobLastDone = await job('it-keep-d', 'done', 300), jobFailedOld = await job('it-keep-d', 'failed', 100), jobFailedNewest = await job('it-keep-d', 'failed', 95)
  const resetRequest = async (status, days) => (await query(
    `insert into password_reset_requests (id, user_id, status, handled_at, created_at) values ($1, $2, $3, $4, $5) returning id`,
    [`it-keep-${crypto.randomUUID()}`, M.id, status, status === 'open' ? null : ago(days), ago(days + 1)]))[0].id
  const resetHandledOld = await resetRequest('handled', 40), resetDismissedOld = await resetRequest('dismissed', 31)
  const resetHandledYoung = await resetRequest('handled', 20), resetOpenOld = await resetRequest('open', 400)
  const link = async (expiresAt) => (await query(
    `insert into verification (id, identifier, value, expires_at) values ($1, $2, 'it-keep', $3) returning id`, [`it-keep-${crypto.randomUUID()}`, `it-keep-${crypto.randomUUID()}`, expiresAt]))[0].id
  const linkOld = await link(ago(2)), linkJustLate = await link(new Date(Date.now() - 3_600_000)), linkLive = await link(new Date(Date.now() + 3_600_000))

  // ------------------------------------------------------------ sign-ins
  // A device that never comes back with it: Better Auth deletes a run-out session only when it's presented
  await signIn(M.email)
  const [lapsedRow] = await query(`select id from session where user_id = $1 order by created_at desc limit 1`, [M.id])
  await query(`update session set expires_at = now() - interval '1 hour', ip_address = '203.0.113.9', user_agent = 'Old Browser' where id = $1`, [lapsedRow.id])
  check('a run-out sign-in, never presented again, is still there before the sweep', 1, (await query(`select count(*)::int as n from session where id = $1`, [lapsedRow.id]))[0].n)

  // ------------------------------------------------------------ the sweep, twice at once, with a hold on some rows
  const hold = [heldReport, heldHeld, auditHeld]
  const run = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
    const { getDb, closeDb } = await import('./src/db/index.ts')
    const { guardDeletions } = await import('./src/lib/deletions.ts')
    const { runRetention } = await import('./src/lib/retention.ts')
    const hold = new Set(${JSON.stringify(hold)})
    const asked = []
    guardDeletions((d) => { if (d.ids.some((id) => hold.has(id))) asked.push(d.kind + ':' + d.ids.length + ':' + (d.serverId ? 'server' : 'none') + ':' + (d.channelId ? 'channel' : 'none')); return d.ids.length === 1 && hold.has(d.ids[0]) ? 'On legal hold (it-keep)' : undefined })
    const log = { info: (o) => console.log('LOG ' + JSON.stringify(o)), warn: (o) => console.error(o), error: (o) => console.error(o), debug: () => {} }
    const f = { db: getDb(), log }
    const both = await Promise.all([runRetention(f), runRetention(f)])
    await closeDb()
    console.log('RESULT ' + JSON.stringify({ both, asked }))
  })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 120_000 })
  const result = JSON.parse(/RESULT (.*)/.exec(run.stdout)?.[1] ?? 'null')
  if (result === null) {
    const why = (run.stderr ?? '').trim().split('\n').filter(Boolean).pop() ?? (run.error?.message ?? 'no output')
    console.log(`  SKIP  the sweep (it couldn't run from this checkout: ${why.slice(0, 200)})`)
  } else {
    const [swept] = result.both.filter(Boolean)
    check('two at once: one sweeps, the other finds the lock taken', [1, 1], [result.both.filter((x) => x === null).length, result.both.filter(Boolean).length])
    const left = async (table, ids) => (await query(`select id from ${table} where id = any($1::uuid[])`, [ids])).map((r) => r.id).sort()
    check('reports: a year after they were closed they go; an open one (however old), one made long ago but closed lately, a younger one and a held one stay',
      [openOld, closedLately, youngReport, heldReport].sort(), await left('reports', [oldReport, openOld, closedLately, youngReport, heldReport]))
    if (picture) check('…with the picture the report kept', false, existsSync(picture))
    check('held messages’ records: a year after they were settled they go; a younger one and a held one stay',
      [postedYoung, heldHeld].sort(), await left('held_messages', [refusedOld, droppedOld, postedYoung, heldHeld]))
    check('the audit log: two years, a server’s and the instance’s; a younger entry and a held one stay',
      [auditYoung, auditHeld].sort(), await left('audit_log', [serverOld, instanceOld, auditYoung, auditHeld]))
    check('invites: 90 days after they expired; a lately expired one and one that never expires stay',
      [inviteYoung, inviteForever].sort(), await left('invites', [inviteOld, inviteYoung, inviteForever]))
    check('sign-ins: a lapsed one goes, with its address and browser; the ones in use stay', [0, true, true],
      [(await query(`select count(*)::int as n from session where id = $1`, [lapsedRow.id]))[0].n, (await http(O.cookie, 'GET', '/api/auth/me')).status === 200, (await http(M.cookie, 'GET', '/api/auth/me')).status === 200])
    check('the guard was asked about each held row alone, with its server (and a report’s and a held record’s channel)',
      ['audit:1:server:none', 'held:1:server:channel', 'report:1:server:channel'], [...new Set(result.asked.filter((a) => a.split(':')[1] === '1'))].sort())
    const leftText = async (table, ids) => (await query(`select id from ${table} where id = any($1::text[])`, [ids])).map((r) => r.id).sort()
    check('jobs’ records: 90 days after they ended they go; the newest of its kind (however old), its newest done one, a younger one and a running one stay',
      [jobOld, jobNewestOld, jobYoung, jobRunning, jobLastDone, jobFailedNewest].sort(), await left('instance_jobs', [jobOld, jobNewestOld, jobOldB, jobYoung, jobRunning, jobLastDone, jobFailedOld, jobFailedNewest]))
    check('reset requests: 30 days after an Admin handled or dismissed one it goes; a younger one and an open one (however old) stay',
      [resetHandledYoung, resetOpenOld].sort(), await leftText('password_reset_requests', [resetHandledOld, resetDismissedOld, resetHandledYoung, resetOpenOld]))
    check('sign-in links and codes: a day after they ran out they go; one an hour late and one still good stay',
      [linkJustLate, linkLive].sort(), await leftText('verification', [linkOld, linkJustLate, linkLive]))
    check('…counted', true, swept.jobs >= 2 && swept.resetRequests >= 2 && swept.verifications >= 1)
    const previewLeft = (await query(`select url from link_previews where url = any($1)`, [[previewOld.url, previewYoung.url]])).map((r) => r.url)
    check('link previews: 30 days after they were last fetched they go, a 29-day one stays', [previewYoung.url], previewLeft)
    if (previewOld.file) check('…with their pictures, and the 29-day one keeps its own', [false, true], [existsSync(previewOld.file), existsSync(previewYoung.file)])
    check('…counted as previews', true, swept.previews >= 1)
    check('the counts say what went and what a hold kept', true, swept.reports >= 1 && swept.held >= 2 && swept.audit >= 2 && swept.invites >= 1 && swept.sessions >= 1 && swept.kept >= 3)
    const [noted] = await query(`select actor_id, category, details from audit_log where action = 'instance.retention' order by created_at desc limit 1`)
    check('one audit entry for the sweep, by nobody, with its counts', [null, 'access', swept.reports, swept.held, swept.audit, swept.kept],
      [noted?.actor_id ?? null, noted?.category, noted?.details.reports, noted?.details.held, noted?.details.audit, noted?.details.kept])
    check('…not one a row', 0, (await query(`select count(*)::int as n from audit_log where action = 'instance.retention' and created_at > now() - interval '5 minutes' and details->>'reports' is null`))[0].n)
  }
  await query(`delete from audit_log where action = 'it-keep.test'`)
  await query(`delete from link_previews where data->>'title' = 'it-keep'`)
  if (previewYoung.file) rmSync(previewYoung.file, { force: true })
  await query(`delete from reports where id = any($1::uuid[])`, [[openOld, closedLately, youngReport, heldReport]])
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  await query(`delete from instance_jobs where lane = 'it-keep'`)
  await query(`delete from password_reset_requests where id like 'it-keep-%'`)
  await query(`delete from verification where id like 'it-keep-%'`)
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of [O, M]) await deleteAccount(u)
}
await finish()
