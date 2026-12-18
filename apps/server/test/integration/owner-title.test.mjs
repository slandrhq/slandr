// The owner's title (0.9.20): what a server calls its Master. Set and cleared by the Master alone, a role name's rules,
// the word filter, no instance rank's name, heard live by the server, audited, kept through a transfer (whose typed
// phrase is the same), and on every shape a member reads the server from.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, query, sleep, PASSWORD, seededRole } from './helpers.mjs'

const P = 'it-ownertitle'
await cleanupLeftovers(P)

const O = await signUp(P, 'owner'), M = await signUp(P, 'min'), U = await signUp(P, 'member'), N = await signUp(P, 'next')
// Instance Admins of two kinds (0.9.20's reset): one who may look in to moderate, one who holds Lock server settings
const A = await signUp(P, 'looker'), L = await signUp(P, 'locker')
const users = [O, M, U, N, A, L]
const sockets = []
const madeRoles = []

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Robotics Club' })).json
  const serverId = created.server.id
  check('a new server: the default title (null)', null, created.server.ownerTitle)
  await joinByInvite(O, serverId, M, U, N)
  const roles = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  const ministrator = seededRole(roles, 'provost')
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${ministrator.id}/members/${M.id}`)

  const owner = `/api/servers/${serverId}/roles/owner`
  const title = (who, t) => http(who.cookie, 'PATCH', owner, { title: t })
  const mine = async (who) => (await http(who.cookie, 'GET', '/api/servers')).json.servers.find((s) => s.id === serverId)
  const audited = async () => (await query(`select details from audit_log where action = 'server.owner-title' and server_id = $1 order by created_at`, [serverId])).map((r) => [r.details.from, r.details.to])

  // ------------------------------------------------------------ only the Master
  check('a Ministrator can’t set it, even holding Manage roles', 403, (await title(M, 'President')).status)
  check('…nor a member', 403, (await title(U, 'President')).status)
  check('a body without a title is refused, in words', [400, 'Send a title, or null for the default.'], await http(O.cookie, 'PATCH', owner, {}).then((r) => [r.status, r.json?.message]))

  // ------------------------------------------------------------ set, heard, audited
  const ms = await connect(M)
  sockets.push(ms)
  const heard = []
  ms.on('server:updated', (e) => heard.push(e.server))
  await sleep(200)
  const set = await title(O, '  President  ')
  check('the Master sets it (trimmed)', [200, 'President'], [set.status, set.json?.ownerTitle])
  await sleep(300)
  check('the server’s members hear it: its id and the title, nothing else', [[serverId, 'President']], heard.map((s) => [s.id, s.ownerTitle]))
  check('…and only those two fields', ['id', 'ownerTitle'], Object.keys(heard[0] ?? {}).sort())
  check('GET /api/servers carries it for everyone', ['President', 'President'], [(await mine(U))?.ownerTitle, (await mine(O))?.ownerTitle])
  check('GET /api/servers/:id too', 'President', (await http(U.cookie, 'GET', `/api/servers/${serverId}`)).json.server.ownerTitle)
  check('the same title again changes nothing (no second entry, nothing heard)', [200, 1], [(await title(O, 'President')).status, (await audited()).length])
  await sleep(200)
  check('…nothing heard', 1, heard.length)
  await title(O, 'Captain')
  check('audited: from the default, then from one to another', [[null, 'President'], ['President', 'Captain']], await audited())
  const entry = (await query(`select category, actor_id from audit_log where action = 'server.owner-title' and server_id = $1 order by created_at desc limit 1`, [serverId]))[0]
  check('…under Roles, by the Master', ['roles', O.id], [entry?.category, entry?.actor_id])

  // ------------------------------------------------------------ the rules
  const refused = async (t) => { const r = await title(O, t); return [r.status, r.json?.code ?? null] }
  check('longer than a role name (32)', [400, null], await refused('x'.repeat(33)))
  check('…32 is fine', 200, (await title(O, 'x'.repeat(32))).status)
  check('two lines', [400, null], await refused('Head\nCook'))
  check('an invisible character', [400, null], await refused('Pres​ident'))
  check('@everyone', [400, null], await refused('@everyone'))
  const tooLong = await title(O, 'y'.repeat(40))
  check('the length’s words, with the number', 'A title can be up to 32 characters', tooLong.json?.message)
  for (const rank of ['Creator', 'admin', 'A d m i n', 'ＨＯＳＴ', 'User.', 'Server Admin', 'Co-Creator']) {
    check(`an instance rank: “${rank}”`, [409, 'INSTANCE_RANK'], await refused(rank))
  }
  // Invisible characters (the second read's probe): refused as such, before any rank is read
  for (const hidden of ['Server Ad\u034Fmin', 'Co-Crea\u034Ftor', 'Admin\u3164', '\u3164', 'Pres\u00ADident']) {
    check(`an invisible character: ${JSON.stringify(hidden)}`, [400, 'A title can’t hold invisible characters'], await title(O, hidden).then((r) => [r.status, r.json?.message]))
  }
  // Lookalikes: other alphabets, accents, digits and symbols, glued, numbered and plural forms
  for (const rank of ['\u0410dmin', '\u0391dmin', '\u00C0dmin', 'Cr\u00E8ator', 'Adm1n', 'H0st', '@dmin', 'U5er', 'SuperAdmin', 'InstanceAdmin', 'Admin2', 'Admins', 'Hosts']) {
    check(`a lookalike of a rank: “${rank}”`, [409, 'INSTANCE_RANK'], await refused(rank))
  }
  for (const word of ['Administrator', 'Hostess', 'Userbase']) check(`a real longer word: “${word}”`, [200, word], await title(O, word).then((r) => [r.status, r.json?.ownerTitle]))
  const rankWords = await title(O, 'Admin')
  check('…says which rank, and whose', true, /reads as Admin, one of .+’s own ranks\. Pick another title\./.test(rankWords.json?.message ?? ''))
  const [ownRole] = await query(`insert into instance_roles (name, permissions, position) values ($1, 0, 9000) returning id`, [`Staff ${P}`])
  try {
    check('an instance role’s own name', [409, 'INSTANCE_RANK'], await refused(`staff ${P}`))
  } finally {
    await query(`delete from instance_roles where id = $1`, [ownRole.id])
  }
  check('“Head Host” and “Power User”: Host and User only refused whole', [200, 200], [(await title(O, 'Head Host')).status, (await title(O, 'Power User')).status])
  const filter = await http(O.cookie, 'POST', `/api/servers/${serverId}/filters`, { name: 'Words', words: ['overlord'] })
  check('a word filter', 201, filter.status)
  const filtered = await title(O, 'Supreme Overlord')
  check('the server’s word filter refuses a title', [403, 'WORD_FILTER', true], [filtered.status, filtered.json?.code, /doesn’t allow “overlord”/.test(filtered.json?.message ?? '')])
  await http(O.cookie, 'DELETE', `/api/servers/${serverId}/filters/${filter.json.filter.id}`)
  check('refusals keep what it was', 'Power User', (await mine(O))?.ownerTitle)

  // ------------------------------------------------------------ clear
  check('null clears it', [200, null], await title(O, null).then((r) => [r.status, r.json?.ownerTitle]))
  await title(O, 'Captain')
  check('empty clears it', [200, null], await title(O, '   ').then((r) => [r.status, r.json?.ownerTitle]))
  await title(O, 'Captain')
  check('“Principal” (any case or spacing) is the default: stored as null', [200, null], await title(O, ' P r i n c i p a l ').then((r) => [r.status, r.json?.ownerTitle]))
  check('…audited as back to the default', ['Captain', null], (await audited()).at(-1))
  // “Master”, the default until 0.9.21, typed by hand is a title like any other (0.9.21), kept as typed
  check('“Master” typed by hand is kept as typed', [200, 'Master'], await title(O, 'Master').then((r) => [r.status, r.json?.ownerTitle]))
  await title(O, null)

  // ------------------------------------------------------------ an instance Admin puts it back to Master (0.9.20)
  await title(O, 'Captain')
  const [looks] = await query(`insert into instance_roles (name, permissions, position) values ($1, $2, 3) returning id`, [`${P} lookers ${Date.now()}`, (1 << 12) | (1 << 13)])
  const [locks] = await query(`insert into instance_roles (name, permissions, position) values ($1, $2, 3) returning id`, [`${P} lockers ${Date.now()}`, 1 << 18])
  madeRoles.push(looks.id, locks.id)
  await query(`update "user" set role = 'member', instance_role_id = $2 where id = $1`, [A.id, looks.id])
  await query(`update "user" set role = 'member', instance_role_id = $2 where id = $1`, [L.id, locks.id])
  const reset = (who) => http(who.cookie, 'DELETE', owner)
  check('the Master can’t reset it (they change it with PATCH)', 403, (await reset(O)).status)
  check('…nor a Ministrator', 403, (await reset(M)).status)
  check('…nor a member', 403, (await reset(U)).status)
  check('an Admin who could moderate but isn’t looking in isn’t told the server is there', 404, (await reset(A)).status)
  // (0.10.0 F9a, S114: one not in the server and not looking in is told it isn't there, 404, as for no such server; 403 before)
  check('an Admin can’t set a title of their own, and isn’t told the server is there', 404, (await http(L.cookie, 'PATCH', owner, { title: 'Overseer' })).status)
  check('looking in read-only isn’t enough', [200, 403], [(await http(A.cookie, 'POST', `/api/instance/servers/${serverId}/view`, { mode: 'view' })).status, (await reset(A)).status])
  check('looking in to moderate', 200, (await http(A.cookie, 'POST', `/api/instance/servers/${serverId}/view`, { mode: 'moderate' })).status)
  heard.length = 0
  const back = await reset(A)
  check('…the Admin puts it back to Master', [200, null, null], [back.status, back.json?.ownerTitle, (await mine(U))?.ownerTitle])
  await sleep(300)
  check('…the server hears it', [[serverId, null]], heard.map((s) => [s.id, s.ownerTitle]))
  const resetEntry = (await query(`select actor_id, category, details from audit_log where action = 'server.owner-title-reset' and server_id = $1`, [serverId]))
  check('…audited as an Admin’s reset, saying what it was', [[A.id, 'roles', 'Captain', true]], resetEntry.map((r) => [r.actor_id, r.category, r.details.from, r.details.byAdmin]))
  const told = await query(`select kind, text from user_notices where user_id = $1 order by created_at desc limit 1`, [O.id])
  check('…and the Principal is told in a notice', ['settings-locked', true], [told[0]?.kind, /set the owner’s title of Robotics Club back to Principal \(it was “Captain”\)/.test(told[0]?.text ?? '')])
  check('…already the default: nothing more to do, nothing audited', [200, 1], [(await reset(A)).status, (await query(`select count(*)::int as n from audit_log where action = 'server.owner-title-reset' and server_id = $1`, [serverId]))[0].n])
  await title(O, 'Captain')
  check('an Admin holding Lock server settings resets it without looking in', [200, null], await reset(L).then((r) => [r.status, r.json?.ownerTitle]))

  // ------------------------------------------------------------ a transfer: the phrase, and the title stays with the server
  await title(O, 'President')
  const base = `/api/servers/${serverId}/transfer`
  const phrase = `I relinquish the server unto ${N.name}`
  const asked = await http(O.cookie, 'POST', base, { toUserId: N.id, phrase, password: PASSWORD })
  check('the typed phrase is the same with a title', [201, 'pending'], [asked.status, asked.json?.transfer?.status])
  check('the request carries the server’s title', 'President', asked.json?.transfer?.server?.ownerTitle)
  check('…and so does the recipient’s list', ['President'], (await http(N.cookie, 'GET', '/api/users/me/transfers')).json.transfers.map((t) => t.server.ownerTitle))
  check('the recipient accepts', 200, (await http(N.cookie, 'POST', `${base}/accept`)).status)
  check('the title stays with the server', 'President', (await mine(N))?.ownerTitle)
  check('the old Master can’t change it any more', 403, (await title(O, 'Chief')).status)
  check('the new Master can', [200, 'Chief'], await title(N, 'Chief').then((r) => [r.status, r.json?.ownerTitle]))

  await http(N.cookie, 'DELETE', `/api/servers/${serverId}`)
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u).catch(() => {})
  for (const id of madeRoles) await query(`delete from instance_roles where id = $1`, [id]).catch(() => {})
}
await finish()
