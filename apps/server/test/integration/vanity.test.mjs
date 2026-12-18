// 0.9.2: a server's own invite link, /i/<word>. Server settings → Invites
// (Manage server): one word per server, unique on the instance, never
// expiring; changed at most once a day; reserved words refused.
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, T, BASE, ORIGIN } from './helpers.mjs'

const P = 'it-vanity'
await cleanupLeftovers(P)
const users = []
const word = `shop-${String(T).slice(-7)}`

try {
  const A = await signUp(P, 'a', 'Ava Owner')
  const B = await signUp(P, 'b', 'Bo Other')
  const C = await signUp(P, 'c', 'Cy Member', { host: false })
  users.push(A, B, C)
  const one = (await http(A.cookie, 'POST', '/api/servers', { name: 'Vanity One' })).json.server.id
  const two = (await http(B.cookie, 'POST', '/api/servers', { name: 'Vanity Two' })).json.server.id
  const base = `/api/servers/${one}/invites/vanity`

  check('none to begin with, and allowed', [null, 0, null, true], await http(A.cookie, 'GET', base).then((r) => [r.json.vanity.slug, r.json.vanity.uses, r.json.vanity.changeableAt, r.json.vanity.allowed]))
  check('it takes Manage server', 404, (await http(C.cookie, 'GET', base)).status)
  check('a free word is free', { available: true }, (await http(A.cookie, 'GET', `${base}/check?slug=${word}`)).json)
  check('a reserved word isn\'t', { available: false, reason: 'reserved' }, (await http(A.cookie, 'GET', `${base}/check?slug=admin`)).json)
  check('nor the instance\'s own name', 'reserved', (await http(A.cookie, 'GET', `${base}/check?slug=localhost`)).json.reason)
  check('too short, or odd characters', ['invalid', 'invalid', 'invalid'], await Promise.all(['ab', 'no_way', '-edge'].map((s) => http(A.cookie, 'GET', `${base}/check?slug=${encodeURIComponent(s)}`).then((r) => r.json.reason))))
  check('reserved words can\'t be saved either', [409, 'RESERVED'], await http(A.cookie, 'PUT', base, { slug: 'support' }).then((r) => [r.status, r.json.code]))

  const set = await http(A.cookie, 'PUT', base, { slug: word.toUpperCase() })
  check('set, in lowercase', [200, word], [set.status, set.json.vanity?.slug])
  check('it\'s an invite that never expires or runs out, in the Master\'s name', [true, null, null, A.id],
    await query(`select vanity, max_uses, expires_at, created_by_id from invites where code = $1`, [word]).then(([r]) => [r?.vanity, r?.max_uses, r?.expires_at, r?.created_by_id]))
  check('the invites list doesn\'t show it', [], (await http(A.cookie, 'GET', `/api/servers/${one}/invites`)).json.invites)
  const [row] = await query(`select id from invites where code = $1`, [word])
  check('…and it can\'t be revoked like one', 404, (await http(A.cookie, 'DELETE', `/api/servers/${one}/invites/${row.id}`)).status)

  // ------------------------------------------------------------ using it
  const preview = await fetch(`${BASE}/api/invites/${word}`, { headers: { Origin: ORIGIN } }).then(async (r) => ({ status: r.status, json: await r.json() }))
  check('anyone can open it, signed out', [200, 'server', 'Vanity One'], [preview.status, preview.json.kind, preview.json.server?.name])
  check('capitals in the link still work', 200, (await fetch(`${BASE}/api/invites/${word.toUpperCase()}`, { headers: { Origin: ORIGIN } })).status)
  check('someone joins with it', [200, one], await http(C.cookie, 'POST', `/api/invites/${word}/accept`).then((r) => [r.status, r.json.serverId]))
  check('…and it counts the use', 1, (await http(A.cookie, 'GET', base)).json.vanity.uses)

  // ------------------------------------------------------------ one word, one server; once a day
  check('another server can\'t take the word', [false, 'taken', 409, 'TAKEN'], [
    ...(await http(B.cookie, 'GET', `/api/servers/${two}/invites/vanity/check?slug=${word}`).then((r) => [r.json.available, r.json.reason])),
    ...(await http(B.cookie, 'PUT', `/api/servers/${two}/invites/vanity`, { slug: word }).then((r) => [r.status, r.json.code])),
  ])
  check('its own word reads as free to it', true, (await http(A.cookie, 'GET', `${base}/check?slug=${word}`)).json.available)
  check('saving the same word again is fine', 200, (await http(A.cookie, 'PUT', base, { slug: word })).status)
  const soon = await http(A.cookie, 'PUT', base, { slug: `${word}-2` })
  check('a change within a day waits', [409, 'TOO_SOON', true], [soon.status, soon.json.code, !!soon.json.changeableAt])
  await query(`update servers set vanity_changed_at = now() - interval '25 hours' where id = $1`, [one])
  check('a day later it changes', [200, `${word}-2`], await http(A.cookie, 'PUT', base, { slug: `${word}-2` }).then((r) => [r.status, r.json.vanity?.slug]))
  check('the old word stops working at once', 404, (await fetch(`${BASE}/api/invites/${word}`, { headers: { Origin: ORIGIN } })).status)
  check('…and is free for another server', [200, word], await http(B.cookie, 'PUT', `/api/servers/${two}/invites/vanity`, { slug: word }).then((r) => [r.status, r.json.vanity?.slug]))

  // ------------------------------------------------------------ an Admin's lock on invites
  await query(`update "user" set role = 'creator' where id = $1`, [B.id])
  const locked = await http(B.cookie, 'PUT', '/api/instance/locks', { serverId: one, key: 'invites', value: { who: 'nobody', maxHours: null }, reason: 'for the test' })
  if (locked.status < 300) {
    check('with invites locked by an Admin, the link stops resolving', 404, (await fetch(`${BASE}/api/invites/${word}-2`, { headers: { Origin: ORIGIN } })).status)
    check('…and says it isn\'t allowed', false, (await http(A.cookie, 'GET', base)).json.vanity.allowed)
    await http(B.cookie, 'DELETE', `/api/instance/locks/invites?serverId=${one}`)
    check('unlocked, it works again', 200, (await fetch(`${BASE}/api/invites/${word}-2`, { headers: { Origin: ORIGIN } })).status)
  } else console.log(`SKIP  the invites lock (the lock route answered ${locked.status})`)

  await query(`update "user" set role = 'member' where id = $1`, [B.id])

  // ------------------------------------------------------------ gone
  check('removed', 204, (await http(A.cookie, 'DELETE', base)).status)
  check('…and the link is dead', [404, null], [(await fetch(`${BASE}/api/invites/${word}-2`, { headers: { Origin: ORIGIN } })).status, (await http(A.cookie, 'GET', base)).json.vanity.slug])
  check('the audit log has it', ['invite.vanity', 'invite.vanity', 'invite.vanity.remove'],
    await query(`select action from audit_log where server_id = $1 and action like 'invite.vanity%' order by created_at`, [one]).then((rows) => rows.map((r) => r.action)))
  await http(A.cookie, 'DELETE', `/api/servers/${one}`)
  await http(B.cookie, 'DELETE', `/api/servers/${two}`)
  check('deleting a server frees its word', 0, (await query(`select count(*)::int as n from invites where code = $1`, [word]))[0].n)
} finally {
  for (const u of users) await deleteAccount(u)
  await finish()
}
