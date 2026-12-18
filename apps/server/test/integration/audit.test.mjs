// The audit log (6.6): server, role, channel, invite and instance changes
// are recorded, and the log reads back newest first with category filters,
// search and paging, for View audit log holders only.
import { createRequire } from 'node:module'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, setRank, T, REPO, BASE, ORIGIN, PASSWORD } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const upload = async (cookie, path, buffer) => {
  const form = new FormData()
  form.append('file', new Blob([buffer]), 'picture.png')
  const res = await fetch(BASE + path, { method: 'POST', headers: { Cookie: cookie, Origin: ORIGIN }, body: form })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const picture = (width, height, background = '#3a6b8a') => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer()

const P = 'it-audit'
await cleanupLeftovers(P)

const A = await signUp(P, 'admin', 'Audra Admin'), O = await signUp(P, 'owner', 'Otto Owner'), M = await signUp(P, 'member', 'Mia Member')
const users = [A, O, M]

try {
  await setRank(A.id, 'admin')
  const mark = new Date().toISOString()
  const name = `Audit ${T}`
  const created = (await http(O.cookie, 'POST', '/api/servers', { name })).json
  const serverId = created.server.id
  await joinByInvite(O, serverId, M)
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}`, { name: `${name} 2` })
  const role = (await http(O.cookie, 'POST', `/api/servers/${serverId}/roles`, { name: 'Helpers' })).json.role
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/roles/${role.id}`, { name: 'Helpers+', permissions: 8 })
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${role.id}/members/${M.id}`)
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${role.id}/members/${M.id}`) // already held: not logged twice
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/roles/${role.id}/members/${M.id}`)
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/roles/${role.id}`)
  const channel = (await http(O.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'notes' })).json.channel
  await http(O.cookie, 'PATCH', `/api/servers/${serverId}/channels/${channel.id}`, { name: 'minutes' })
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/channels/${channel.id}`)
  const inv = (await http(O.cookie, 'POST', `/api/servers/${serverId}/invites`, {})).json.invite
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/invites/${inv.id}`)
  const iinv = (await http(A.cookie, 'POST', '/api/instance/invites', { maxUses: 1 })).json.invite
  await http(A.cookie, 'DELETE', `/api/instance/invites/${iinv.id}`)
  const [{ default_server_slots: slots }] = await query(`select default_server_slots from instance_settings`)
  await http(A.cookie, 'PATCH', '/api/instance', { defaultServerSlots: slots })
  const mine = await query(`select action, category, details, server_id from audit_log where created_at >= $1 and actor_id = any($2) order by created_at`, [mark, [A.id, O.id]])
  check('each change is recorded, in order', [
    'server.create', 'server.rename', 'role.create', 'role.rename', 'role.permissions', 'role.grant', 'role.revoke', 'role.delete',
    'channel.create', 'channel.rename', 'channel.delete', 'invite.revoke', 'invite.create', 'invite.revoke', 'instance.settings',
  ], mine.map((m) => m.action))
  check('with names as they were', [name, `${name} 2`, 'notes', 'minutes'], [mine[0].details.server, mine[1].details.to, mine[8].details.channel, mine[9].details.to])

  // ------------------------------------------------------------ reading it
  const read = (who, params = '') => http(who.cookie, 'GET', `/api/instance/audit${params}`)
  // bit: instance VIEW_AUDIT_LOG refused
  check('only View audit log', [403, 403], [(await read(O)).status, (await read(M)).status])
  const all = await read(A, `?q=${encodeURIComponent(name)}`)
  // bit: instance VIEW_AUDIT_LOG granted
  check('search by server', [200, 12], [all.status, all.json.entries.length])
  check('newest first, who and where', ['invite.revoke', 'Otto Owner', `${name} 2`], [all.json.entries[0].action, all.json.entries[0].actor.name, all.json.entries[0].server.name])
  const roles = await read(A, `?category=roles&q=${encodeURIComponent(name)}`)
  check('filter by category', ['roles'], [...new Set(roles.json.entries.map((e) => e.category))])
  const grant = roles.json.entries.find((e) => e.action === 'role.grant')
  check('the target is named', 'Mia Member', grant?.target?.name)
  check('search by person', true, (await read(A, '?q=Mia%20Member')).json.entries.some((e) => e.action === 'role.grant'))
  const page1 = await read(A, `?limit=5&q=${encodeURIComponent(name)}`)
  const page2 = await read(A, `?limit=5&q=${encodeURIComponent(name)}&before=${encodeURIComponent(page1.json.entries.at(-1).createdAt)}`)
  check('pages', [5, true, 5, false], [page1.json.entries.length, page1.json.more, page2.json.entries.length, page2.json.entries.some((e) => page1.json.entries.some((f) => f.id === e.id))])
  check('odd searches are just text', 200, (await read(A, '?q=%25_%5C')).status)
  // Deleted, it takes its own entries with it but the one saying so, kept by name (0.10.0, F7, W11-11; it kept them all)
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  const afterDelete = await query(`select action, server_id, details from audit_log where created_at >= $1 and actor_id = $2 order by created_at`, [mark, O.id])
  check('a deleted server keeps only the entry saying so, by name', [['server.delete'], null, `${name} 2`], [afterDelete.map((m) => m.action), afterDelete.at(-1)?.server_id, afterDelete.at(-1)?.details.server])

  // ------------------------------------------------------------ the gaps W11-9 found (0.10.0 F9)
  // Each of these is done once by whoever may, and writes one row with the actor and the names; 20 role moves at once
  // write 20. No row holds what would let someone in: a webhook's token, a password, a key
  const since = new Date().toISOString()
  const s2 = (await http(O.cookie, 'POST', '/api/servers', { name: `Gaps ${T}` })).json
  const gaps = s2.server.id, gb = `/api/servers/${gaps}`
  await joinByInvite(O, gaps, M)
  const rowsOf = async (action, who = null) => query(`select actor_id, server_id, target_user_id, details from audit_log where action = $1 and created_at >= $2 ${who ? 'and actor_id = $3' : ''} order by created_at`, who ? [action, since, who] : [action, since])
  // 1. a role moved: 20 roles, each moved up at once by the Principal (each swap holds the server's lock in turn)
  const twenty = []
  for (let i = 0; i < 20; i++) twenty.push((await http(O.cookie, 'POST', `${gb}/roles`, { name: `Gap ${i}` })).json.role)
  const moves = await Promise.all(twenty.map((r) => http(O.cookie, 'POST', `${gb}/roles/${r.id}/move`, { direction: 'up' })))
  const moved = await rowsOf('role.move', O.id)
  check('20 role moves at once: 20 × 200, 20 rows, each naming its role and the way it went', [Array(20).fill(200), 20, 20, true],
    [moves.map((r) => r.status), moved.length, new Set(moved.map((m) => m.details.role)).size, moved.every((m) => m.server_id === gaps && m.details.direction === 'up')])
  // 2. a transfer offered, withdrawn, offered again and turned down
  const phrase = `I relinquish the server unto ${M.name}`
  const offer = () => http(O.cookie, 'POST', `${gb}/transfer`, { toUserId: M.id, phrase, password: PASSWORD })
  check('(offered, withdrawn, offered, turned down)', [201, 204, 201, 204], [(await offer()).status, (await http(O.cookie, 'DELETE', `${gb}/transfer`)).status, (await offer()).status, (await http(M.cookie, 'POST', `${gb}/transfer/decline`)).status])
  const [offered] = await rowsOf('server.transfer-offer'), [withdrawn] = await rowsOf('server.transfer-cancel'), [declined] = await rowsOf('server.transfer-decline')
  check('a transfer offered, withdrawn and turned down: three rows, by whom, to whom', [[O.id, M.id, M.name], [O.id, M.id, M.name], [M.id, O.id, O.name], 2],
    [[offered?.actor_id, offered?.target_user_id, offered?.details.to], [withdrawn?.actor_id, withdrawn?.target_user_id, withdrawn?.details.to], [declined?.actor_id, declined?.target_user_id, declined?.details.from], (await rowsOf('server.transfer-offer')).length])
  // 3. a webhook renamed, its picture set and removed
  const hookMade = (await http(O.cookie, 'POST', `${gb}/channels/${s2.defaultChannelId}/webhooks`, { name: 'Deploys' })).json.webhook
  const token = hookMade.url.split('/').at(-1)
  await http(O.cookie, 'PATCH', `${gb}/channels/${s2.defaultChannelId}/webhooks/${hookMade.id}`, { name: 'Releases' })
  await upload(O.cookie, `${gb}/channels/${s2.defaultChannelId}/webhooks/${hookMade.id}/avatar`, await picture(64, 64))
  await http(O.cookie, 'DELETE', `${gb}/channels/${s2.defaultChannelId}/webhooks/${hookMade.id}/avatar`)
  const [renamed] = await rowsOf('webhook.rename'), pictures = await rowsOf('webhook.picture')
  check('a webhook renamed, its picture set and removed', [['Deploys', 'Releases', 'chat'], [false, true]], [[renamed?.details.from, renamed?.details.to, renamed?.details.channel], pictures.map((p) => p.details.removed)])
  // 4. the server's icon, banner and picture for search and sharing
  await upload(O.cookie, `${gb}/icon`, await picture(256, 256))
  await upload(O.cookie, `${gb}/banner`, await picture(1500, 500))
  await http(O.cookie, 'DELETE', `${gb}/banner`)
  await query(`update servers set public = true where id = $1`, [gaps])
  await upload(O.cookie, `${gb}/search-image`, await picture(1200, 630))
  await http(O.cookie, 'DELETE', `${gb}/search-image`)
  check('the icon set, the banner set and removed, the search picture set and removed', [1, [false, true], [false, true]],
    [(await rowsOf('server.icon', O.id)).length, (await rowsOf('server.banner', O.id)).map((r) => r.details.removed), (await rowsOf('server.search-image', O.id)).map((r) => r.details.removed)])
  // 5 (servers' themes on and off for a server) was in the log already: server.theme
  // 6. a reset request dismissed
  const [resetRow] = await query(`insert into password_reset_requests (id, user_id) values (gen_random_uuid()::text, $1) returning id`, [M.id])
  check('(an Admin dismisses a request for a new password)', 204, (await http(A.cookie, 'DELETE', `/api/instance/reset-requests/${resetRow.id}`)).status)
  const [dismissed] = await rowsOf('user.reset-request-dismissed')
  check('…in the log by the account’s name, not its address', [A.id, M.id, M.name, false], [dismissed?.actor_id, dismissed?.target_user_id, dismissed?.details.name, JSON.stringify(dismissed?.details ?? {}).includes('@')])
  // 7. a job stopped
  const [job] = await query(`insert into instance_jobs (lane, runner, kind, requested_by, payload) values ('storage', 'server', 'measure', $1, '{"secret":"job-payload-${T}"}') returning id`, [A.id])
  check('(an Admin stops a storage job)', 200, (await http(A.cookie, 'POST', `/api/instance/jobs/${job.id}/stop`)).status)
  const [stopped] = await rowsOf('job.stop')
  check('…in the log: which lane and kind, not its payload', [A.id, 'storage', 'measure', false], [stopped?.actor_id, stopped?.details.lane, stopped?.details.kind, JSON.stringify(stopped?.details ?? {}).includes('job-payload')])
  // 8 (a backup server's key read, the copies' key kept) is backups-offsite's, with the container stood in for
  // 9. an export stopped or deleted, and an import cleared
  check('(an export asked for, then stopped)', [202, 204], [(await http(O.cookie, 'POST', `${gb}/export`, { includeFiles: false })).status, (await http(O.cookie, 'DELETE', `${gb}/export`)).status])
  const [importRow] = await query(`insert into server_archives (kind, user_id, status, source, preview, expires_at) values ('import', $1, 'uploaded', 'archive', $2, now() + interval '1 day') returning id`,
    [O.id, { name: 'Old Club', instance: 'old.example', exportedAt: since, includesFiles: false, channels: 1, roles: 1, emoji: 0, messages: 3, files: 0 }])
  check('(an import cleared)', 204, (await http(O.cookie, 'DELETE', `/api/server-imports/${importRow.id}`)).status)
  check('an export stopped and an import cleared, each a row', [[gaps, true], [null, 'Old Club', false]],
    [((r) => [r?.server_id, r?.details.stopped])((await rowsOf('server.export-delete'))[0]), ((r) => [r?.server_id, r?.details.name, r?.details.stopped])((await rowsOf('server.import-delete'))[0])])
  // Nothing that opens anything: the webhook's token, the password typed, the job's payload
  const text = JSON.stringify(await query(`select details from audit_log where created_at >= $1`, [since]))
  check('none of the rows holds the webhook’s token, the password or the job’s payload', [false, false, false], [text.includes(token), text.includes(PASSWORD), text.includes(`job-payload-${T}`)])
  // …and Instance admin → Audit log has words for each (apps/client/test/unit/audit-words.test.mjs holds every action to one)
  const listed = (await read(A, `?q=${encodeURIComponent(`Gaps ${T}`)}`)).json.entries.map((e) => e.action)
  check('the audit page lists them', true, ['role.move', 'server.transfer-offer', 'server.transfer-cancel', 'server.transfer-decline', 'webhook.rename', 'webhook.picture', 'server.icon', 'server.banner', 'server.search-image', 'server.export-delete'].every((a) => listed.includes(a)))
  await http(O.cookie, 'DELETE', gb)

  // ---------------------------------------------------------------- a deleted server's audit log (0.10.0, F7, W11-11)
  // Its own entries go with it; the entry saying it was deleted and what an instance Admin did to it stay, as the
  // instance's, with its name; an entry a module's guard holds (the test plugin's, when it's loaded) stays too
  const goingName = `Going ${T}`
  const going = (await http(O.cookie, 'POST', '/api/servers', { name: goingName })).json.server.id
  const own = []
  for (let i = 0; i < 20; i++) {
    own.push((await query(`insert into audit_log (actor_id, server_id, category, action, details) values ($1, $2, $3, $4, $5) returning id`,
      [O.id, going, ['moderation', 'roles', 'servers'][i % 3], ['member.timeout', 'role.update', 'server.update'][i % 3], { server: goingName, n: i }]))[0].id)
  }
  check('(an Admin locks its name)', 200, (await http(A.cookie, 'PUT', '/api/instance/locks', { serverId: going, key: 'name', value: { name: goingName } })).status)
  const adminKick = (await query(`insert into audit_log (actor_id, server_id, category, action, details) values ($1, $2, 'moderation', 'member.kick', $3) returning id`, [A.id, going, { server: goingName, byAdmin: true }]))[0].id
  const [lockEntry] = await query(`select id from audit_log where server_id = $1 and action = 'lock.set'`, [going])
  const plugin = (await http(null, 'GET', '/api/plugins/test-plugin/ping')).status === 200
  if (plugin) await http(null, 'POST', '/api/plugins/test-plugin/hold-item', { id: own[0] })
  const before = (await query(`select count(*)::int as n from audit_log where server_id = $1`, [going]))[0].n
  check('(the server, with 23 entries: its creation, 20 more, an Admin’s lock and an Admin’s removal, deleted)', [23, true], [before, (await http(O.cookie, 'DELETE', `/api/servers/${going}`)).status < 300])
  if (plugin) await http(null, 'DELETE', `/api/plugins/test-plugin/hold-item/${own[0]}`)
  const ownLeft = (await query(`select id from audit_log where id = any($1::uuid[])`, [own])).map((r) => r.id)
  check('a deleted server’s own entries go with it (but one a guard holds)', plugin ? [own[0]] : [], ownLeft)
  const kept = await query(`select action, server_id, details->>'server' as server from audit_log where id = any($1::uuid[]) or (action = 'server.delete' and details->>'server' = $2) order by action`, [[lockEntry?.id, adminKick].filter(Boolean), goingName])
  check('…the entry saying it was deleted, the Admin’s lock and the Admin’s removal stay, as the instance’s, with its name',
    [['lock.set', null, goingName], ['member.kick', null, goingName], ['server.delete', null, goingName]], kept.map((k) => [k.action, k.server_id, k.server]))
  if (plugin) check('…and the server went, though a guard held one of its entries', 0, (await query(`select count(*)::int as n from servers where id = $1`, [going]))[0].n)
  await query(`delete from audit_log where id = any($1::uuid[]) or (details->>'server' = $2)`, [[...own, adminKick], goingName])
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const u of users) {
    for (const s of await query(`select id from servers where owner_id = $1`, [u.id])) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
}
await finish()
