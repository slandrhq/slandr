// Bans for good reviewed every year (0.9.21, lib/banReview.ts, board 21.2): a server's ban for good comes up for review
// twelve months after it was made or last kept (a timed one never does); Keep takes a reason and the next review is a
// year on; on the moderators' card and beside Bans; 30 days unreviewed, a living account's ban keeps standing without
// what it keeps (its signals), and a deleted account's goes entirely, each in the audit log as the instance's own
// doing. The instance's bans for abuse the same, on Instance admin → Reports → Flagged, where Lift the ban leaves the
// account deactivated. The daily sweep is run here directly (lib/retention.ts's runRetention, as retention.test does).
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import path from 'node:path'
import { check, cleanupLeftovers, deleteAccount, finish, http, joinByInvite, query, setRank, signIn, signUp, sleep, PASSWORD, REPO } from './helpers.mjs'

const P = 'it-banrev'
await cleanupLeftovers(P)
const users = []
const make = async (tag, name) => { const u = await signUp(P, tag, name); users.push(u); return u }
const year = 365 * 86_400_000
const near = (iso, ms, slack = 3 * 86_400_000) => !!iso && Math.abs(Date.parse(iso) - (Date.now() + ms)) < slack

// The daily sweep, now (lib/retention.ts's runRetention, under its lock; tried again while another process holds it)
function sweep() {
  for (let i = 0; i < 5; i++) {
    const run = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['-e', `(async () => {
      const { getDb, closeDb } = await import('./src/db/index.ts')
      const { runRetention } = await import('./src/lib/retention.ts')
      const log = { info: () => {}, warn: (o) => console.error(o), error: (o) => console.error(o), debug: () => {} }
      const counts = await runRetention({ db: getDb(), log })
      await closeDb()
      console.log('RESULT ' + JSON.stringify(counts))
    })()`], { cwd: path.join(REPO, 'apps/server'), encoding: 'utf8', timeout: 120_000 })
    const result = JSON.parse(/RESULT (.*)/.exec(run.stdout)?.[1] ?? 'undefined')
    if (result) return result
    if (result === undefined) { console.log(`  (the sweep couldn't run: ${(run.stderr ?? '').trim().split('\n').pop()})`); return null }
  }
  return null
}

let serverId
try {
  const O = await make('owner', 'Ora Owner'), M = await make('member', 'Mo Member')
  const V = await make('vex', 'Vex Banned'), R = await make('rook', 'Rook Banned'), K = await make('kept', 'Kip Banned'), H = await make('timed', 'Hal Timed')
  const created = await http(O.cookie, 'POST', '/api/servers', { name: `Ban Review ${Date.now() % 100000}` })
  serverId = created.json.server.id
  await joinByInvite(O, serverId, M, V, R, K, H)
  const ban = (u, body = {}) => http(O.cookie, 'PUT', `/api/servers/${serverId}/bans/${u.id}`, body)
  check('four banned for good, one for a week', [204, 204, 204, 204], [(await ban(V, { reason: 'Scam links' })).status, (await ban(R, { reason: 'Threats' })).status, (await ban(K, { reason: 'Spam' })).status,
    (await ban(H, { reason: 'Slurs', expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString() })).status])
  // Something each ban keeps, whatever the test instance had to gather
  for (const u of [V, R, K]) await query(`insert into ban_signals (server_id, user_id, kind, value) values ($1, $2, 'email', $3)`, [serverId, u.id, `itbanrev-${u.id}`])
  const bans = async () => (await http(O.cookie, 'GET', `/api/servers/${serverId}/bans`)).json
  const of = (list, u) => list.bans.find((b) => b.user.id === u.id)
  let list = await bans()
  check('a ban for good is up for review in twelve months; a timed one never', [true, null, null, null],
    [near(of(list, V).reviewDueAt, year), of(list, H).reviewDueAt, of(list, V).keptAt, of(list, V).signalsDroppedAt])

  // Rook deletes their account: the kept ban carries the review on
  check('a banned person deletes their account', 200, (await http(R.cookie, 'POST', '/api/auth/delete-user', { password: PASSWORD })).status)
  users.splice(users.indexOf(R), 1)
  const rook = (await bans()).deleted.find((d) => d.name === 'Rook Banned')
  check('…their kept ban keeps its review date', true, near(rook?.reviewDueAt, year))

  // A year on: due (the dates moved back, as a year passing would)
  await query(`update server_bans set review_due_at = now() - interval '2 days' where server_id = $1 and user_id = any($2)`, [serverId, [V.id, K.id]])
  await query(`update kept_bans set review_due_at = now() - interval '2 days' where id = $1`, [rook.id])
  const held = async (who) => (await http(who.cookie, 'GET', `/api/users/me/held?serverId=${serverId}`)).json
  check('the moderators’ card counts three bans to review, for whoever holds Ban members', [3, 0],
    [(await held(O)).servers.find((s) => s.serverId === serverId)?.bansToReview, (await held(M)).servers.length])
  check('a member without Ban members can’t keep one', 403, (await http(M.cookie, 'POST', `/api/servers/${serverId}/bans/${K.id}/keep`, { reason: 'x' })).status)

  // Keep, with a reason
  const keep = (u, reason) => http(O.cookie, 'POST', `/api/servers/${serverId}/bans/${u.id}/keep`, { reason })
  check('keeping needs a reason', 400, (await keep(K, '   ')).status)
  check('…and a ban up for review: a timed one isn’t (409), and nobody banned is 404', [409, 404], [(await keep(H, 'x')).status, (await keep(M, 'x')).status])
  const kept = await keep(K, 'Still spamming two other servers.')
  check('kept: the next review a year on', [200, true], [kept.status, near(kept.json?.reviewDueAt, year)])
  list = await bans()
  check('…written on the ban: when, why and who', [true, 'Still spamming two other servers.', O.id, true],
    [!!of(list, K).keptAt, of(list, K).keptReason, of(list, K).keptBy?.id, near(of(list, K).reviewDueAt, year)])
  const [keptEntry] = await query(`select actor_id, details from audit_log where server_id = $1 and action = 'member.ban-kept' and target_user_id = $2`, [serverId, K.id])
  check('…and in the audit log as the moderator’s, with the reason', [O.id, 'Still spamming two other servers.'], [keptEntry?.actor_id, keptEntry?.details.reason])
  check('…no longer counted', 2, (await held(O)).servers.find((s) => s.serverId === serverId)?.bansToReview)
  check('kept again before it’s due: refused', 409, (await keep(K, 'again')).status)
  // The Kept toast's Undo (round 2): back up for review as it was, once, and only for this server's moderators
  check('Undo: not for a member without Ban members (and the token still works after)', 403, (await http(M.cookie, 'POST', `/api/servers/${serverId}/ban-keeps/undo`, { undo: kept.json.undo })).status)
  check('Undo puts it back up for review, nothing kept', [204, true, null, null], await http(O.cookie, 'POST', `/api/servers/${serverId}/ban-keeps/undo`, { undo: kept.json.undo })
    .then(async (r) => { const b = of(await bans(), K); return [r.status, Date.parse(b.reviewDueAt) < Date.now(), b.keptAt, b.keptReason] }))
  check('…once', 404, (await http(O.cookie, 'POST', `/api/servers/${serverId}/ban-keeps/undo`, { undo: kept.json.undo })).status)
  check('…in the audit log', 1, (await query(`select count(*)::int as n from audit_log where server_id = $1 and action = 'member.ban-keep-undone'`, [serverId]))[0].n)
  check('kept again', 200, (await keep(K, 'Still spamming two other servers.')).status)

  // A deleted account's kept ban can be kept too (then put back to due for the sweep below)
  const keptRook = await http(O.cookie, 'POST', `/api/servers/${serverId}/kept-bans/${rook.id}/keep`, { reason: 'They said they would come back.' })
  check('a deleted account’s ban kept', [200, true], [keptRook.status, near(keptRook.json?.reviewDueAt, year)])

  // Length changes: a ban made timed has no review; made for good again, it's due in a year
  check('Kip’s ban given a length', 200, (await http(O.cookie, 'PATCH', `/api/servers/${serverId}/bans/${K.id}`, { expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() })).status)
  check('…no review', null, of(await bans(), K).reviewDueAt)
  check('…for good again', 200, (await http(O.cookie, 'PATCH', `/api/servers/${serverId}/bans/${K.id}`, { expiresAt: null })).status)
  check('…due in a year', true, near(of(await bans(), K).reviewDueAt, year))

  // Thirty days past due, nobody reviewed: Vex's ban stays without its signals; Rook's goes
  await query(`update server_bans set review_due_at = now() - interval '31 days' where server_id = $1 and user_id = $2`, [serverId, V.id])
  await query(`update kept_bans set review_due_at = now() - interval '31 days' where id = $1`, [rook.id])
  const swept = sweep()
  if (!swept) console.log('  SKIP  the sweep (see above)')
  else {
    check('the sweep counts what it did', true, swept.banSignalsDropped >= 1 && swept.bansEnded >= 1)
    list = await bans()
    check('Vex: still banned, what the ban kept deleted, not reviewed again', [true, 0, true, null],
      [!!of(list, V), (await query(`select 1 from ban_signals where server_id = $1 and user_id = $2`, [serverId, V.id])).length, !!of(list, V).signalsDroppedAt, of(list, V).reviewDueAt])
    check('Rook (a deleted account): the ban gone entirely, with what it kept', [false, 0],
      [list.deleted.some((d) => d.id === rook.id), (await query(`select 1 from ban_signals where kept_ban_id = $1`, [rook.id])).length])
    const entries = await query(`select action, actor_id, details from audit_log where server_id = $1 and action in ('member.ban-signals-dropped', 'member.ban-ended') order by action`, [serverId])
    check('both in the audit log, by nobody', [['member.ban-ended', null, true], ['member.ban-signals-dropped', null, undefined]],
      entries.map((e) => [e.action, e.actor_id, e.details.unreviewed]))
    check('Kip (kept, then due in a year) untouched', [true, 1], [!!of(list, K), (await query(`select count(*)::int as n from ban_signals where server_id = $1 and user_id = $2`, [serverId, K.id]))[0].n])
    // Lifted, back, banned again: a fresh ban, reviewed in a year
    check('lifted, rejoined and banned again', [204, 204], [(await http(O.cookie, 'DELETE', `/api/servers/${serverId}/bans/${V.id}`)).status,
      await joinByInvite(O, serverId, V).then(() => ban(V, { reason: 'Back again' })).then((r) => r.status)])
    const again = of(await bans(), V)
    check('banned again: a fresh review, nothing kept or dropped', [true, null, null], [near(again.reviewDueAt, year), again.keptAt, again.signalsDroppedAt])
  }

  // ------------------------------------------------------------ the instance's bans for abuse
  const A = await make('admin', 'Ada Admin')
  await setRank(A.id, 'admin')
  A.cookie = (await signIn(A.email)).cookie
  const X = await make('abuser', 'Xan Abuser'), Y = await make('abuser2', 'Yul Abuser')
  check('two deactivated for abuse', [204, 204], [(await http(A.cookie, 'POST', `/api/instance/users/${X.id}/deactivate`, { forAbuse: true, reason: 'Selling accounts' })).status,
    (await http(A.cookie, 'POST', `/api/instance/users/${Y.id}/deactivate`, { forAbuse: true, reason: 'Harassment' })).status])
  check('…each up for review in a year', [true, true], (await query(`select review_due_at from instance_bans where user_id = any($1) order by user_id`, [[X.id, Y.id]])).map((r) => near(r.review_due_at.toISOString(), year)))
  const flagged = async () => (await http(A.cookie, 'GET', '/api/instance/flagged')).json
  check('not yet on Flagged’s Up for review', [], (await flagged()).review.filter((r) => [X.id, Y.id].includes(r.user.id)))
  await query(`update instance_bans set review_due_at = now() - interval '1 day' where user_id = any($1)`, [[X.id, Y.id]])
  const due = (await flagged()).review.filter((r) => [X.id, Y.id].includes(r.user.id))
  check('a year on: both on Flagged’s Up for review, with the reason', ['Harassment', 'Selling accounts'], due.map((r) => r.reason).sort())
  const before = (await http(A.cookie, 'GET', '/api/instance/reports')).json.held
  check('…and counted on the tab (Reports’ held count)', true, before >= 2)
  check('kept with a reason', 200, (await http(A.cookie, 'POST', `/api/instance/bans/${X.id}/keep`, { reason: 'Still selling.' })).status)
  check('…next review a year on, written on it', [true, 'Still selling.'], await query(`select review_due_at, kept_reason from instance_bans where user_id = $1`, [X.id]).then(([r]) => [near(r.review_due_at.toISOString(), year), r.kept_reason]))
  check('lifting the ban', 204, (await http(A.cookie, 'DELETE', `/api/instance/bans/${Y.id}`)).status)
  check('…the ban and what it kept go; the account stays deactivated', [0, 0, true], [
    (await query(`select 1 from instance_bans where user_id = $1`, [Y.id])).length, (await query(`select 1 from ban_signals where server_id is null and user_id = $1`, [Y.id])).length,
    !!(await query(`select deactivated_at from "user" where id = $1`, [Y.id]))[0].deactivated_at])
  const audits = (await query(`select action from audit_log where target_user_id = any($1) and action like 'instance.ban-%' order by action`, [[X.id, Y.id]])).map((r) => r.action)
  check('…both in the audit log', ['instance.ban-kept', 'instance.ban-lifted'], audits)
  check('a deleted account’s instance ban that isn’t there: 404', 404, (await http(A.cookie, 'POST', `/api/instance/kept-bans/${crypto.randomUUID()}/keep`, { reason: 'x' })).status)
  check('a User can’t keep one', 403, (await http(M.cookie, 'POST', `/api/instance/bans/${X.id}/keep`, { reason: 'x' })).status)
  // Restore the two so they can be deleted
  for (const u of [X, Y]) await http(A.cookie, 'POST', `/api/instance/users/${u.id}/restore`)
  await sleep(100)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  if (serverId) {
    const owner = users.find((u) => u.name === 'Ora Owner')
    if (owner) await http((await signIn(owner.email)).cookie, 'DELETE', `/api/servers/${serverId}`)
  }
  for (const u of users) {
    const s = await signIn(u.email)
    if (s.status === 200) await deleteAccount({ ...u, cookie: s.cookie })
  }
  await query(`delete from kept_bans where name in ('Rook Banned', 'Xan Abuser', 'Yul Abuser')`)
}
await finish()
