// 1.0.0 without end-to-end encryption (batch 100-no-e2ee, slice 1): the server takes nothing sealed and runs none of the
// encryption, and every stored row stays as it was. Every /api/e2ee route an app of 0.9.2 to 0.10.2 calls answers 409
// E2EE_OFF (GET / too: an older app that read an account without its own device would delete its keys), GET
// /api/e2ee/held says only whether there's a recovery key; a message, edit, file, reaction or report carrying anything
// sealed is refused ENCRYPTION_UNAVAILABLE; a plain one in a conversation that's encrypted is ENCRYPTED_ONLY, and so is
// a call there; a conversation waiting for its keys works as a plain one. And under ten accounts sending fifty sealed
// requests each at once, nothing is stored.
import { BASE, ORIGIN, check, confirm, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, connect, emit, setRank } from './helpers.mjs'

const P = 'it-no-e2ee'
await cleanupLeftovers(P)

const A = await signUp(P, 'a', 'Ada Sealed'), B = await signUp(P, 'b', 'Bea Plain'), C = await signUp(P, 'c', 'Cal Outside'), D = await signUp(P, 'd', 'Dee Target'), X = await signUp(P, 'admin', 'Xi Admin')
const crowd = await Promise.all(Array.from({ length: 10 }, (_, i) => signUp(P, `m${i}`, `Member ${i}`)))
const users = [A, B, C, D, X, ...crowd]
const sockets = []

// What the encryption keeps, counted and summed, before and after: none of it may change here
const KEPT = ['e2ee_devices', 'e2ee_backups', 'e2ee_key_packages', 'e2ee_package_keys', 'e2ee_commits', 'e2ee_groups', 'e2ee_welcomes', 'e2ee_epoch_keys', 'e2ee_signer_books', 'e2ee_sealed']
// (the conversations' own rows by `ids`: other suites can run beside this one)
async function kept(ids) {
  const out = {}
  for (const t of KEPT) out[t] = (await query(`select count(*)::int n, coalesce(md5(string_agg(t::text, '|' order by t::text)), '') h from ${t} t`))[0]
  out.sealedMessages = (await query(`select count(*)::int n, coalesce(md5(string_agg(id || content || e2ee_epoch, '|' order by id)), '') h from messages where e2ee_epoch is not null and channel_id = any($1)`, [ids]))[0]
  out.messages = (await query(`select count(*)::int n from messages where channel_id = any($1)`, [ids]))[0]
  out.channels = (await query(`select coalesce(md5(string_agg(id || encryption || e2ee_format, '|' order by id)), '') h from channels where id = any($1)`, [ids]))[0]
  out.reports = (await query(`select count(*)::int n from reports where channel_id = any($1)`, [ids]))[0]
  out.sealedFiles = (await query(`select count(*)::int n from attachments where encrypted`))[0]
  out.flag = (await query(`select e2ee_enabled from instance_settings where id = 1`))[0]
  return out
}
const SEALED = (n = 64) => `3.${Buffer.alloc(n, 7).toString('base64')}`
const upload = async (user, channelId, query = '') => {
  const form = new FormData()
  form.append('file', new Blob([Buffer.from('plain words')], { type: 'text/plain' }), 'notes.txt')
  const res = await fetch(`${BASE}/api/attachments?channelId=${channelId}${query}`, { method: 'POST', body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const codeOf = (r) => `${r.status} ${r.json?.code ?? r.json?.reason ?? ''}`.trim()

try {
  const serverId = (await http(A.cookie, 'POST', '/api/servers', { name: 'No Seals Here' })).json.server.id
  await joinByInvite(A, serverId, B, D, ...crowd)
  await setRank(X.id, 'admin')
  const [general] = await query(`select id from channels where server_id = $1 and type = 'text' order by position limit 1`, [serverId])
  const open = async (who, other) => (await http(who.cookie, 'POST', '/api/dms', { userId: other.id })).json.channelId
  // Three conversations as an instance of 0.10.2 left them: encrypted, waiting for someone's keys, and off
  const on = await open(A, B), waiting = await open(B, crowd[0]), off = await open(A, crowd[1])
  await query(`update channels set encryption = 'on', e2ee_format = 3 where id = $1`, [on])
  await query(`update channels set encryption = 'waiting' where id = $1`, [waiting])
  const sealedRow = async (channelId, author) => (await query(`insert into messages (nonce, channel_id, author_id, content, e2ee_epoch) values ($1, $2, $3, $4, 1) returning id`,
    [crypto.randomUUID(), channelId, author.id, SEALED()]))[0].id
  const plainRow = async (channelId, author, content = 'from before') => (await query(`insert into messages (nonce, channel_id, author_id, content) values ($1, $2, $3, $4) returning id`,
    [crypto.randomUUID(), channelId, author.id, content]))[0].id
  const sealedOn = await sealedRow(on, A), plainOn = await plainRow(on, A), sealedOff = await sealedRow(off, A)
  await query(`insert into e2ee_backups (user_id, wrapped, verifier_hash, recovery_created_at) values ($1, 'wrapped', 'hash', '2026-11-01T00:00:00Z')`, [A.id])
  await query(`insert into e2ee_devices (user_id, name, public_key, status) values ($1, 'Ada''s laptop', 'pk', 'active')`, [A.id])
  await query(`update instance_settings set e2ee_enabled = true where id = 1`)
  const mine = [on, waiting, off]
  const before = await kept(mine)

  // ------------------------------------------------------------ /api/e2ee
  const ROUTES = [
    ['GET', '/'], ['POST', '/devices'], ['POST', '/devices/:id/seen'], ['PUT', '/backup'], ['GET', '/backup'], ['POST', '/backup/rotate'], ['PUT', '/backup/list'],
    ['GET', '/devices/:id/keys'], ['POST', '/devices/:id/approval'], ['GET', '/approvals'], ['GET', '/approvals/:id'], ['POST', '/approvals/:id/answer'],
    ['POST', '/approvals/:id/reveal'], ['POST', '/approvals/:id/confirm'], ['DELETE', '/approvals/:id'], ['POST', '/devices/:id/approve'], ['GET', '/devices/:id/grant'],
    ['POST', '/start-over'], ['DELETE', '/devices/:id'], ['PUT', '/devices/:id/mls'], ['GET', '/devices/:id/key-packages'], ['POST', '/channels/:c/encryption'],
    ['POST', '/stamps'], ['GET', '/channels/:c'], ['POST', '/channels/:c/key-packages'], ['GET', '/channels/:c/commits'], ['POST', '/channels/:c/commits'],
    ['POST', '/channels/:c/restart'], ['GET', '/channels/:c/welcome'], ['GET', '/channels/:c/epoch-keys'], ['PUT', '/channels/:c/epoch-keys'],
    ['POST', '/channels/:c/sealed'], ['GET', '/channels/:c/sealed'], ['GET', '/export'], ['GET', '/channels/:c/export'],
  ]
  const [device] = await query(`select id from e2ee_devices where user_id = $1`, [A.id])
  const path = (p) => `/api/e2ee${p === '/' ? '' : p}`.replace(':id', device.id).replace(':c', on)
  // (Confirm it's you first where 0.10.2 asked for it: the route keeps that guard, and answers the same once it's passed)
  await confirm(A)
  const answers = []
  for (const [method, p] of ROUTES) {
    const r = await http(A.cookie, method, path(p), method === 'GET' || method === 'DELETE' ? undefined : { epoch: 1, content: SEALED(), proof: 'x', channelIds: [on] })
    answers.push(`${method} ${p} ${codeOf(r)}${r.json?.message === 'Encryption is turned off on this instance.' ? '' : ' (other words)'}`)
  }
  const refused = answers.filter((a) => a.endsWith(' 409 E2EE_OFF'))
  console.log(`  every 0.10.2 /api/e2ee route: ${refused.length} of ${ROUTES.length} answer 409 E2EE_OFF in today's words`)
  check('every /api/e2ee route of 0.10.2, GET / included, answers 409 E2EE_OFF in today\'s words', answers.map((a) => a.replace(/ \d{3} .*$/, ' 409 E2EE_OFF')), answers)
  check('GET /api/e2ee carries no account and no device list (an older app would forget its keys on one)', [409, false, false],
    [(await http(A.cookie, 'GET', '/api/e2ee')).status, 'account' in ((await http(A.cookie, 'GET', '/api/e2ee')).json ?? {}), JSON.stringify((await http(A.cookie, 'GET', '/api/e2ee')).json).includes('devices')])
  check('Instance admin → Encryption\'s numbers: 409 E2EE_OFF for an Admin too', '409 E2EE_OFF', codeOf(await http(X.cookie, 'GET', '/api/e2ee/stats')))
  check('signed out: 401, as before', 401, (await http(null, 'GET', '/api/e2ee')).status)
  const held = await http(A.cookie, 'GET', '/api/e2ee/held')
  check('GET /api/e2ee/held: whether there\'s a recovery key, and since when, nothing else', [200, { hasBackup: true, recoveryCreatedAt: '2026-11-01T00:00:00.000Z' }], [held.status, held.json])
  check('…and none for someone who never used encryption', { hasBackup: false, recoveryCreatedAt: null }, (await http(B.cookie, 'GET', '/api/e2ee/held')).json)

  // ------------------------------------------------------------ messages
  const [aS, bS, wS] = [await connect(A), await connect(B), await connect(crowd[0])]
  sockets.push(aS, bS, wS)
  const send = (s, channelId, content, extra = {}) => emit(s, 'message:send', { channelId, content, nonce: crypto.randomUUID(), ...extra })
  const sealedSends = [await send(aS, on, SEALED(), { e2ee: { epoch: 1 } }), await send(aS, off, SEALED(), { e2ee: { epoch: 1 } }), await send(aS, general.id, SEALED(), { e2ee: { epoch: 1 } })]
  check('a sealed message is refused ENCRYPTION_UNAVAILABLE: in an encrypted conversation, one that\'s off, and a server\'s channel',
    [[false, 'ENCRYPTION_UNAVAILABLE'], [false, 'ENCRYPTION_UNAVAILABLE'], [false, 'ENCRYPTION_UNAVAILABLE']], sealedSends.map((r) => [r.success, r.code]))
  check('…in words that say so', 'Encrypted messages aren’t in this version of Slandr. Reload Slandr.', sealedSends[0].error)
  const plainOnSend = await send(bS, on, 'can you read this?')
  check('a plain message in an encrypted conversation: ENCRYPTED_ONLY, pointing to Continue without encryption',
    [false, 'ENCRYPTED_ONLY', 'This conversation is encrypted, and this version of Slandr can’t send encrypted messages. To send here, continue without encryption.'],
    [plainOnSend.success, plainOnSend.code, plainOnSend.error])
  check('a conversation waiting for its keys takes plain messages, both ways', [true, true], [(await send(bS, waiting, 'still plain')).success, (await send(wS, waiting, 'yes')).success])
  check('…and so does one that\'s off', true, (await send(aS, off, 'hello')).success)

  // ------------------------------------------------------------ edits
  const edit = (who, channelId, id, body) => http(who.cookie, 'PATCH', `/api/dms/${channelId}/messages/${id}`, body)
  check('a sealed edit: 409 ENCRYPTION_UNAVAILABLE', '409 ENCRYPTION_UNAVAILABLE', codeOf(await edit(A, on, sealedOn, { content: SEALED(), e2ee: { epoch: 1 } })))
  check('a plain edit over a sealed message: 409 ENCRYPTION_UNAVAILABLE, and what was sealed stays', ['409 ENCRYPTION_UNAVAILABLE', SEALED(), 1],
    [codeOf(await edit(A, off, sealedOff, { content: 'overwritten' })), ...Object.values((await query(`select content, e2ee_epoch from messages where id = $1`, [sealedOff]))[0])])
  check('a plain message from before stays editable in an encrypted conversation, as in 0.10.2', [200, 'from before, fixed'],
    [(await edit(A, on, plainOn, { content: 'from before, fixed' })).status, (await query(`select content from messages where id = $1`, [plainOn]))[0].content])
  const inServer = (await send(aS, general.id, 'server words')).messageId
  check('a sealed edit in a server\'s channel: 409 ENCRYPTION_UNAVAILABLE', '409 ENCRYPTION_UNAVAILABLE',
    codeOf(await http(A.cookie, 'PATCH', `/api/servers/${serverId}/channels/${general.id}/messages/${inServer}`, { content: 'x'.repeat(5000), e2ee: { epoch: 1 } })))

  // ------------------------------------------------------------ files
  check('a sealed file: 409 ENCRYPTION_UNAVAILABLE, wherever', ['409 ENCRYPTION_UNAVAILABLE', '409 ENCRYPTION_UNAVAILABLE'], [codeOf(await upload(A, on, '&encrypted=1')), codeOf(await upload(A, off, '&encrypted=1'))])
  check('a plain file in an encrypted conversation: 409 ENCRYPTED_ONLY', '409 ENCRYPTED_ONLY', codeOf(await upload(B, on)))
  check('a plain file in a conversation waiting for its keys, and in one that\'s off: taken', [201, 201], [(await upload(B, waiting)).status, (await upload(A, off)).status])

  // ------------------------------------------------------------ reactions
  const react = (who, id, emoji = '👍') => http(who.cookie, 'PUT', `/api/messages/${id}/reactions/${encodeURIComponent(emoji)}`)
  check('a reaction on a sealed message: 409 ENCRYPTION_UNAVAILABLE, even where the conversation is off', '409 ENCRYPTION_UNAVAILABLE', codeOf(await react(A, sealedOff)))
  check('a plain reaction in an encrypted conversation: 409 ENCRYPTED_ONLY', '409 ENCRYPTED_ONLY', codeOf(await react(B, plainOn)))
  const waitingMsg = (await send(bS, waiting, 'react to me')).messageId
  check('a reaction in a conversation waiting for its keys: taken', 204, (await react(crowd[0], waitingMsg)).status)

  // ------------------------------------------------------------ calls
  const call = (who, channelId, body = {}) => http(who.cookie, 'POST', `/api/dms/${channelId}/call`, body)
  const onCall = await call(A, on, { e2ee: true })
  check('a call in an encrypted conversation: 403 encrypted, pointing to Continue without encryption', [403, 'encrypted', 'This conversation is encrypted, and this version of Slandr can’t call in it. To call here, continue without encryption.'],
    [onCall.status, onCall.json?.reason, onCall.json?.message])
  const waitingCall = await call(B, waiting)
  check('a call in a conversation waiting for its keys starts, as a plain one, with no encryption in its grant', [200, false, false],
    [waitingCall.status, 'e2ee' in (waitingCall.json ?? {}), !!waitingCall.json?.call?.encrypted])
  await http(B.cookie, 'POST', `/api/dms/${waiting}/call/leave`).catch(() => {})

  // ------------------------------------------------------------ reports
  const report = (who, body) => http(who.cookie, 'POST', '/api/reports', { reason: 'harassment', ...body })
  check('reporting a sealed message: 409 ENCRYPTION_UNAVAILABLE (the person can be reported)', ['409 ENCRYPTION_UNAVAILABLE', 'This message is encrypted, and this version of Slandr can’t report it. You can report the person who sent it.'],
    [codeOf(await report(B, { messageId: sealedOn })), (await report(B, { messageId: sealedOn })).json?.message])
  const opening = { key: Buffer.alloc(32).toString('base64'), body: Buffer.alloc(40).toString('base64') }
  check('a franking proof: 409 ENCRYPTION_UNAVAILABLE, with a sealed message or a plain one', ['409 ENCRYPTION_UNAVAILABLE', '409 ENCRYPTION_UNAVAILABLE'],
    [codeOf(await report(B, { messageId: sealedOn, revealed: { text: 'words', opening, before: [] } })), codeOf(await report(B, { messageId: plainOn, revealed: { text: 'words', opening, before: [] } }))])
  check('a plain message is reported as before', 201, (await report(B, { messageId: plainOn })).status)

  // ------------------------------------------------------------ the instance
  check('/api/instance says encryption is off while the Admin\'s setting is stored on', [false, true],
    [(await http(A.cookie, 'GET', '/api/instance')).json.instance?.e2eeEnabled, (await query(`select e2ee_enabled from instance_settings where id = 1`))[0].e2ee_enabled])
  const patched = await http(X.cookie, 'PATCH', '/api/instance', { e2eeEnabled: false })
  check('an Admin\'s PATCH of it is taken and changes nothing stored', [200, true, false],
    [patched.status, (await query(`select e2ee_enabled from instance_settings where id = 1`))[0].e2ee_enabled, (await http(A.cookie, 'GET', '/api/instance')).json.instance?.e2eeEnabled])

  // ------------------------------------------------------------ an older app, ten accounts, fifty requests each at once
  const pairs = await Promise.all(crowd.map(async (m) => {
    const channelId = await open(m, D)
    await query(`update channels set encryption = 'on', e2ee_format = 3 where id = $1`, [channelId])
    return { m, channelId, sealed: await sealedRow(channelId, m), socket: await connect(m) }
  }))
  sockets.push(...pairs.map((p) => p.socket))
  const theirs = pairs.map((p) => p.channelId)
  const middle = await kept(theirs)
  const KINDS = [
    ['a sealed message', (p) => send(p.socket, p.channelId, SEALED(), { e2ee: { epoch: 1 } }).then((r) => r.code)],
    ['a plain message', (p) => send(p.socket, p.channelId, 'in the clear').then((r) => r.code)],
    ['a sealed edit', (p) => edit(p.m, p.channelId, p.sealed, { content: SEALED(), e2ee: { epoch: 1 } }).then((r) => r.json?.code)],
    ['a plain edit over a sealed message', (p) => edit(p.m, p.channelId, p.sealed, { content: 'gone' }).then((r) => r.json?.code)],
    ['a sealed reaction', (p) => http(p.m.cookie, 'POST', `/api/e2ee/channels/${p.channelId}/sealed`, { epoch: 1, content: SEALED(400) }).then((r) => r.json?.code)],
    ['a commit', (p) => http(p.m.cookie, 'POST', `/api/e2ee/channels/${p.channelId}/commits`, { epoch: 1, commit: SEALED() }).then((r) => r.json?.code)],
    ['key packages', (p) => http(p.m.cookie, 'PUT', `/api/e2ee/devices/${crypto.randomUUID()}/mls`, { signatureKey: 'x', keyPackages: [SEALED()] }).then((r) => r.json?.code)],
    ['a device', (p) => http(p.m.cookie, 'POST', '/api/e2ee/devices', { proof: 'x' }).then((r) => r.json?.code)],
    ['a backup', (p) => http(p.m.cookie, 'PUT', '/api/e2ee/backup', { wrapped: 'x' }).then((r) => r.json?.code)],
    ['an approval', (p) => http(p.m.cookie, 'POST', `/api/e2ee/devices/${crypto.randomUUID()}/approval`, { commitment: 'x' }).then((r) => r.json?.code)],
    ['a reaction on a sealed message', (p) => react(p.m, p.sealed).then((r) => r.json?.code)],
    ['a sealed file', (p) => upload(p.m, p.channelId, '&encrypted=1').then((r) => r.json?.code)],
    ['a franking report', (p) => report(p.m, { messageId: p.sealed, revealed: { text: 'x', opening, before: [] } }).then((r) => r.json?.code)],
    ['an encrypted call', (p) => call(p.m, p.channelId, { e2ee: true }).then((r) => r.json?.reason)],
  ]
  const WANT = { 'a plain message': 'ENCRYPTED_ONLY', 'an encrypted call': 'encrypted' }
  const want = (name) => WANT[name] ?? (/^(a sealed reaction|a commit|key packages|a device|a backup|an approval)$/.test(name) ? 'E2EE_OFF' : 'ENCRYPTION_UNAVAILABLE')
  const started = Date.now()
  const results = await Promise.all(pairs.flatMap((p) => Array.from({ length: 50 }, (_, i) => {
    const [name, go] = KINDS[i % KINDS.length]
    return go(p).then((code) => [name, code], (err) => [name, `threw ${err?.message}`])
  })))
  const wrong = results.filter(([name, code]) => code !== want(name))
  const byKind = Object.fromEntries(KINDS.map(([name]) => [name, results.filter((r) => r[0] === name).length]))
  console.log(`  10 accounts × 50 requests at once (${results.length} in ${Date.now() - started} ms; ${Object.entries(byKind).map(([k, n]) => `${k} ${n}`).join(', ')}): ${results.length - wrong.length} refused with their code, ${wrong.length} not`)
  check('10 accounts × 50 sealed or plain requests at once into encrypted conversations: every one refused with its code', [], wrong.slice(0, 10))
  check('…and nothing they sent was stored: the encryption\'s rows, the sealed messages, the conversations, the reports and the sealed files are as they were', middle, await kept(theirs))

  // ------------------------------------------------------------ nothing changed
  const after = await kept(mine)
  // (what was sent on purpose above: the plain messages that were taken (5) and one report, a plain message's)
  check('the whole suite changed no encryption row, sealed message, sealed file or conversation\'s encryption', { ...before, messages: { n: before.messages.n + 5 }, reports: { n: before.reports.n + 1 } }, after)
} finally {
  for (const s of sockets) s.disconnect()
  await query(`update instance_settings set e2ee_enabled = true where id = 1`)
  for (const u of users) await deleteAccount(u)
}
await finish()
