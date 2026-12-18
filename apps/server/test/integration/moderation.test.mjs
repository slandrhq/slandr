// Moderation (3.7): removing and banning members, lifting bans. The rank
// rule (only below your highest role; the Master over everyone, nobody over
// the Master), invites refused while banned, live events for the person and
// the other members, messages kept, and audit entries.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, query, sleep, seededRole, setRank } from './helpers.mjs'

const P = 'it-mod'
await cleanupLeftovers(P)

const O = await signUp(P, 'owner'), Mi = await signUp(P, 'min'), Mo = await signUp(P, 'mod'), Mo2 = await signUp(P, 'mod2'),
  A = await signUp(P, 'a', 'Alex Member'), B = await signUp(P, 'b'), X = await signUp(P, 'outsider')
const users = [O, Mi, Mo, Mo2, A, B, X]
const sockets = []

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Mod Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  await joinByInvite(O, serverId, Mi, Mo, Mo2, A, B)
  const roles = (await http(O.cookie, 'GET', `/api/servers/${serverId}/roles`)).json.roles
  const role = (kind) => seededRole(roles, kind)
  const grant = (who, name) => http(O.cookie, 'PUT', `/api/servers/${serverId}/roles/${role(name).id}/members/${who.id}`)
  await grant(Mi, 'provost'); await grant(Mo, 'proctor'); await grant(Mo2, 'proctor')

  const kick = (who, target) => http(who.cookie, 'DELETE', `/api/servers/${serverId}/members/${target.id}`)
  const ban = (who, target, reason) => http(who.cookie, 'PUT', `/api/servers/${serverId}/bans/${target.id}`, reason === undefined ? {} : { reason })
  const lift = (who, target) => http(who.cookie, 'DELETE', `/api/servers/${serverId}/bans/${target.id}`)
  const isMember = async (u) => (await query(`select 1 from server_members where server_id = $1 and user_id = $2`, [serverId, u.id])).length === 1
  const invite = async () => (await http(O.cookie, 'POST', `/api/servers/${serverId}/invites`, {})).json.invite.code
  const post = (s, content) => emit(s, 'message:send', { channelId: general, content, nonce: crypto.randomUUID() })

  const ownerSocket = await connect(O), aSocket = await connect(A)
  sockets.push(ownerSocket, aSocket)
  const seen = { left: [], removed: [] }
  ownerSocket.on('member:left', (e) => seen.left.push(e.userId))
  aSocket.on('server:removed', (e) => seen.removed.push(e))
  await emit(ownerSocket, 'channel:join', { channelId: general })
  await emit(aSocket, 'channel:join', { channelId: general })

  // ------------------------------------------------------------ the rank rule
  // bit: server KICK_MEMBERS refused
  check('no permission, no kick', 403, (await kick(B, A)).status)
  check('not yourself', 400, (await kick(Mo, Mo)).status)
  const master = await kick(Mi, O)
  check('nobody removes the Principal', [403, 'Nobody can remove or ban the Principal.'], [master.status, master.json?.message])
  check('not someone ranked above you', 403, (await kick(Mo, Mi)).status)
  check('not someone ranked the same', 403, (await kick(Mo, Mo2)).status)
  // bit: server BAN_MEMBERS refused
  check('a Moderator cannot ban', 403, (await ban(Mo, A)).status)
  check('outsiders get 404', 404, (await kick(X, A)).status)
  check('someone not in the server: 404', 404, (await kick(Mo, X)).status)

  // ------------------------------------------------------------ removing
  check('before: A posts', true, (await post(aSocket, 'written before any of this')).success)
  // bit: server KICK_MEMBERS granted
  check('a Moderator removes a member', 204, (await kick(Mo, A)).status)
  await sleep(300)
  check('no longer a member', false, await isMember(A))
  check('the others see them leave', true, seen.left.includes(A.id))
  check('they are told, not banned', [{ serverId, serverName: 'Mod Server', banned: false, reason: null, byAdmin: false }], seen.removed)
  check('and can look it up later', [200, false, 'Mod Server'], await http(A.cookie, 'GET', `/api/servers/${serverId}/my-removal`).then((r) => [r.status, r.json?.removal?.banned, r.json?.removal?.serverName]))
  const before = aSocket.received.messages.length
  await post(ownerSocket, 'after the removal')
  await sleep(300)
  check('their open tab stops getting messages', before, aSocket.received.messages.length)
  check('they can rejoin with an invite', 200, (await http(A.cookie, 'POST', `/api/invites/${await invite()}/accept`)).status)
  check('back in: nothing to look up', null, (await http(A.cookie, 'GET', `/api/servers/${serverId}/my-removal`)).json?.removal)
  check('a Ministrator removes a Moderator', 204, (await kick(Mi, Mo)).status)
  check('the Master removes anyone', 204, (await kick(O, Mi)).status)
  await joinByInvite(O, serverId, Mi, Mo)
  check('rejoining gives no roles back', [], (await http(O.cookie, 'GET', `/api/servers/${serverId}/members`)).json.members.filter((m) => [Mi.id, Mo.id].includes(m.id) && m.role).map((m) => m.name))
  await grant(Mi, 'provost'); await grant(Mo, 'proctor')

  // ------------------------------------------------------------ banning
  seen.removed.length = 0
  await emit(aSocket, 'channel:join', { channelId: general })
  const banned = await ban(Mi, A, '  Repeated spam in #chat.  ')
  // bit: server BAN_MEMBERS granted
  check('a Ministrator bans a member', 204, banned.status)
  await sleep(300)
  check('removed', false, await isMember(A))
  // expiresAt (0.9.12): null for a ban without a length
  check('they are told why', [{ serverId, serverName: 'Mod Server', banned: true, reason: 'Repeated spam in #chat.', expiresAt: null, byAdmin: false }], seen.removed)
  const list = await http(Mi.cookie, 'GET', `/api/servers/${serverId}/bans`)
  check('the Bans list', [200, A.id, 'Alex Member', 'Repeated spam in #chat.', Mi.id], [list.status, list.json?.bans?.[0]?.user.id, list.json?.bans?.[0]?.user.name, list.json?.bans?.[0]?.reason, list.json?.bans?.[0]?.bannedBy?.id])
  check('Moderators cannot see bans', 403, (await http(Mo.cookie, 'GET', `/api/servers/${serverId}/bans`)).status)
  check('outsiders get 404', 404, (await http(X.cookie, 'GET', `/api/servers/${serverId}/bans`)).status)
  check('their messages stay', true, (await http(O.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).json.messages.some((m) => m.content === 'written before any of this'))

  const code = await invite()
  const preview = await http(A.cookie, 'GET', `/api/invites/${code}`)
  check('the invite page says so, to them', { reason: 'Repeated spam in #chat.', expiresAt: null }, preview.json?.banned)
  check('but not to anyone else', null, (await http(X.cookie, 'GET', `/api/invites/${code}`)).json?.banned)
  const refused = await http(A.cookie, 'POST', `/api/invites/${code}/accept`)
  check('invites are refused', [403, "You're banned from this server.", 'Repeated spam in #chat.'], [refused.status, refused.json?.error, refused.json?.banned?.reason])
  check('and not used up', 0, (await query(`select use_count from invites where code = $1`, [code]))[0].use_count)
  check('my-removal tells them', [200, 'Mod Server', true, 'Repeated spam in #chat.'], await http(A.cookie, 'GET', `/api/servers/${serverId}/my-removal`).then((r) => [r.status, r.json?.removal?.serverName, r.json?.removal?.banned, r.json?.removal?.reason]))
  check('members have nothing on record', null, (await http(B.cookie, 'GET', `/api/servers/${serverId}/my-removal`)).json?.removal)
  check('nor do outsiders', null, (await http(X.cookie, 'GET', `/api/servers/${serverId}/my-removal`)).json?.removal)
  check('banning someone not in the server: 404', 404, (await ban(Mi, X)).status)
  check('a reason is optional', 204, (await ban(O, B)).status)
  check('no reason stored as none', null, (await query(`select reason from server_bans where server_id = $1 and user_id = $2`, [serverId, B.id]))[0].reason)
  check('a reason has a limit', 400, (await ban(O, Mo2, 'x'.repeat(301))).status)

  // ------------------------------------------------------------ lifting
  check('Moderators cannot lift bans', 403, (await lift(Mo, A)).status)
  check('a Ministrator lifts one', 204, (await lift(Mi, A)).status)
  check('lifting twice is a 404', 404, (await lift(Mi, A)).status)
  check('they can rejoin', 200, (await http(A.cookie, 'POST', `/api/invites/${await invite()}/accept`)).status)

  // ------------------------------------------------------------ audit
  const log = await query(`select action, actor_id, target_user_id, details from audit_log where server_id = $1 and category = 'moderation' order by created_at`, [serverId])
  check('removals, bans and lifts are logged', ['member.kick', 'member.kick', 'member.kick', 'member.ban', 'member.ban', 'member.unban'], log.map((l) => l.action))
  check('with who, whom and why', [Mi.id, A.id, 'Alex Member', 'Repeated spam in #chat.', 'moderation'],
    [log[3].actor_id, log[3].target_user_id, log[3].details.name, log[3].details.reason, (await query(`select category from audit_log where server_id = $1 and action = 'member.ban' limit 1`, [serverId]))[0].category])

  // ------------------------------------------------------------ leaving still works
  seen.left.length = 0
  check('leaving', 204, (await http(Mo2.cookie, 'DELETE', `/api/servers/${serverId}/leave`)).status)
  await sleep(300)
  check('others see it', [Mo2.id], seen.left)
  check('the owner still cannot leave', 400, (await http(O.cookie, 'DELETE', `/api/servers/${serverId}/leave`)).status)

  // ------------------------------------------------------------ the rank rule on a ban's length and lifting it (0.10.0 F9)
  // W2-9 (S117): a Principal, a Provost (rank 3), a Proctor (2) and a Moderator (1), both holding Ban
  // members; an instance Admin looking in as a moderator. The Provost bans 10 for good and the look bans 5; then the
  // Proctor, all at once, gives each a minute and lifts each
  {
    const AD = await signUp(P, 'admin', 'Ada Admin'), MD = await signUp(P, 'moder', 'Moe Moderator'), LV = await signUp(P, 'leaver', 'Lee Leaver')
    users.push(AD, MD, LV)
    await setRank(AD.id, 'admin')
    const sid = (await http(O.cookie, 'POST', '/api/servers', { name: 'Rank Bans' })).json.server.id
    const rb = `/api/servers/${sid}`
    const targets = []
    for (let i = 0; i < 19; i++) { const u = await signUp(P, `t${i}`, `Target ${i}`); users.push(u); targets.push(u) }
    await joinByInvite(O, sid, Mi, Mo, MD, LV, ...targets)
    const rs = (await http(O.cookie, 'GET', `${rb}/roles`)).json.roles
    const proctorRole = seededRole(rs, 'proctor')
    await http(O.cookie, 'PATCH', `${rb}/roles/${proctorRole.id}`, { permissions: String(BigInt(proctorRole.permissions) | (1n << 14n)) })
    const modRole = (await http(O.cookie, 'POST', `${rb}/roles`, { name: 'Moderator', permissions: String((1n << 13n) | (1n << 14n)) })).json.role
    for (const [who, r] of [[Mi, seededRole(rs, 'provost')], [Mo, proctorRole], [MD, modRole], [LV, modRole]]) await http(O.cookie, 'PUT', `${rb}/roles/${r.id}/members/${who.id}`)
    const provostBans = targets.slice(0, 10), lookBans = targets.slice(10, 15)
    for (const t of provostBans) await http(Mi.cookie, 'PUT', `${rb}/bans/${t.id}`, { reason: 'provost' })
    check('(an Admin opens a moderating look)', true, (await http(AD.cookie, 'POST', `/api/instance/servers/${sid}/view`, { mode: 'moderate' })).status < 300)
    for (const t of lookBans) await http(AD.cookie, 'PUT', `${rb}/bans/${t.id}`, { reason: 'look' })
    const rows = async () => (await query(`select user_id, banned_by_id, by_admin, expires_at from server_bans where server_id = $1 order by user_id`, [sid]))
    const before = await rows()
    check('(15 bans: the look’s marked as an Admin’s)', [15, 5], [before.length, before.filter((r) => r.by_admin).length])
    const minute = new Date(Date.now() + 60_000).toISOString()
    const tries = await Promise.all([...provostBans, ...lookBans].flatMap((t) => [
      http(Mo.cookie, 'PATCH', `${rb}/bans/${t.id}`, { expiresAt: minute }), http(Mo.cookie, 'DELETE', `${rb}/bans/${t.id}`)]))
    check('the Proctor shortens and lifts the Provost’s 10 and the look’s 5 at once: 30 × 403 BAN_ABOVE_YOU', Array(30).fill([403, 'BAN_ABOVE_YOU']), tries.map((r) => [r.status, r.json?.code]))
    check('…every ban as it was', before, await rows())
    check('…in words that say why', ['Only for bans made by someone whose highest role is below yours.', 'Only the Principal or an instance Admin changes this ban.'], [tries[0].json?.message, tries[20].json?.message])
    // A deleted account's ban, kept: the same rule
    const gone = targets[0]
    await deleteAccount(gone)
    const [keptRow] = await query(`select id, by_admin from kept_bans where server_id = $1 and former_user_id = $2`, [sid, gone.id])
    check('a kept ban (its account deleted) can’t be lifted by the Proctor either', [403, 'BAN_ABOVE_YOU', 1],
      [...(await http(Mo.cookie, 'DELETE', `${rb}/kept-bans/${keptRow.id}`).then((r) => [r.status, r.json?.code])), (await query(`select 1 from kept_bans where id = $1`, [keptRow.id])).length])

    // What the list says each may do
    const listed = (await http(Mo.cookie, 'GET', `${rb}/bans`)).json
    check('GET bans says, for the Proctor, which they may change: none of these 14 and the kept one', [14, 0, false],
      [listed.bans.length, listed.bans.filter((b) => b.canChange).length, listed.deleted.find((k) => k.id === keptRow.id)?.canChange])
    // Let in counts as lifting (decided 2026-11-05): members matched to the Provost's bans (19, and the kept
    // one) and to the look's (5); the Proctor lets all 25 in at once
    {
      const [t15, t16, t17, t18] = targets.slice(15, 19)
      const match = async (member, banned) => (await query(`insert into ban_matches (server_id, user_id, banned_user_id, strength) values ($1, $2, $3, 'strong') returning id`, [sid, member.id, banned.id]))[0].id
      const senior = []
      for (const b of provostBans.slice(1)) senior.push(await match(t15, b), await match(t16, b))
      senior.push(await match(t17, provostBans[1]))
      senior.push((await query(`insert into ban_matches (server_id, user_id, kept_ban_id, strength) values ($1, $2, $3, 'strong') returning id`, [sid, t15.id, keptRow.id]))[0].id)
      const looks = []
      for (const b of lookBans) looks.push(await match(t18, b))
      const waiting = async (ids) => (await query(`select count(*)::int as n from ban_matches where id = any($1) and status = 'waiting'`, [ids]))[0].n
      const letIn = (who, id) => http(who.cookie, 'POST', `${rb}/ban-matches/${id}/let-in`)
      const all = [...senior, ...looks]
      const tried = await Promise.all(all.map((id) => letIn(Mo, id)))
      check('the Proctor lets in 25 at once, matched to the Provost’s bans (20, one kept) and the look’s (5): 25 × 403 BAN_ABOVE_YOU',
        Array(25).fill([403, 'BAN_ABOVE_YOU']), tried.map((r) => [r.status, r.json?.code]))
      check('…all 25 still held, nobody let in, in the Bans page’s words', [25, 0, 'Only for bans made by someone whose highest role is below yours.', 'Only the Principal or an instance Admin changes this ban.'],
        [await waiting(all), (await query(`select 1 from audit_log where server_id = $1 and action = 'member.let-in'`, [sid])).length, tried[0].json?.message, tried[24].json?.message])
      const listOf = async (who) => (await http(who.cookie, 'GET', `${rb}/ban-matches`)).json.matches.filter((m) => all.includes(m.id))
      const proctorSees = await listOf(Mo), provostSees = await listOf(Mi)
      check('GET ban-matches says so: for the Proctor none of the 25, with the reason; for the Provost their 20, not the look’s 5',
        [25, 0, 'Only for bans made by someone whose highest role is below yours.', 20, 5],
        [proctorSees.length, proctorSees.filter((m) => m.canChange).length, proctorSees.find((m) => m.id === senior[0])?.cantChange,
          provostSees.filter((m) => m.canChange).length, provostSees.filter((m) => m.canChange === false).length])
      // Honest use: the maker, the Principal, the look, a senior (the Proctor, on a Moderator's ban) and a maker since gone
      const extra = await signUp(P, 'letin', 'Lou Letin')
      users.push(extra)
      await joinByInvite(O, sid, extra)
      await http(MD.cookie, 'PUT', `${rb}/bans/${extra.id}`, {})
      const byMod = await match(t16, extra)
      await query(`update server_bans set banned_by_id = null where server_id = $1 and user_id = $2`, [sid, provostBans[9].id])
      const goneMade = senior[16]
      check('the Provost lets in on their own ban, the Principal on the Provost’s and the look’s, the look on its own, the Proctor on a Moderator’s and on one whose maker is gone',
        [204, 204, 204, 204, 204, 204],
        [(await letIn(Mi, senior[18])).status, (await letIn(O, senior[2])).status, (await letIn(O, looks[0])).status, (await letIn(AD, looks[1])).status,
          (await letIn(Mo, byMod)).status, (await letIn(Mo, goneMade)).status])
      await query(`delete from ban_matches where server_id = $1`, [sid])
    }

    // Honest use: the Proctor changes and lifts the Moderator's bans and their own
    const [m1, m2, own1] = targets.slice(15, 18)
    await http(MD.cookie, 'PUT', `${rb}/bans/${m1.id}`, {}); await http(MD.cookie, 'PUT', `${rb}/bans/${m2.id}`, {})
    await http(Mo.cookie, 'PUT', `${rb}/bans/${own1.id}`, {})
    const mine = (await http(Mo.cookie, 'GET', `${rb}/bans`)).json.bans.filter((b) => [m1.id, m2.id, own1.id].includes(b.user.id))
    check('…and GET bans says yes for the Moderator’s and their own', [true, true, true], mine.map((b) => b.canChange))
    check('the Proctor changes the Moderator’s ban and lifts it, and lifts their own', [200, 204, 204],
      [(await http(Mo.cookie, 'PATCH', `${rb}/bans/${m1.id}`, { expiresAt: minute })).status, (await http(Mo.cookie, 'DELETE', `${rb}/bans/${m1.id}`)).status, (await http(Mo.cookie, 'DELETE', `${rb}/bans/${own1.id}`)).status])
    // A ban whose maker left the server ranks below everyone: the Moderator lifts it
    const lvT = targets[18]
    check('(a Moderator bans someone, then leaves the server)', [204, 204], [(await http(LV.cookie, 'PUT', `${rb}/bans/${lvT.id}`, {})).status, (await http(LV.cookie, 'DELETE', `${rb}/leave`)).status])
    check('a ban whose maker left is lifted by the Moderator', 204, (await http(MD.cookie, 'DELETE', `${rb}/bans/${lvT.id}`)).status)
    // Keeping a Provost's ban for good stays the Proctor's (it makes a ban last, not end)
    await query(`update server_bans set review_due_at = now() - interval '1 day' where server_id = $1 and user_id = $2`, [sid, provostBans[1].id])
    check('keeping a Provost’s ban up for review works for the Proctor', 200, (await http(Mo.cookie, 'POST', `${rb}/bans/${provostBans[1].id}/keep`, { reason: 'Still a risk.' })).status)
    // The look lifts its own; the Principal lifts the look's and the Provost's
    check('the look lifts its own', 204, (await http(AD.cookie, 'DELETE', `${rb}/bans/${lookBans[0].id}`)).status)
    await http(AD.cookie, 'DELETE', `/api/instance/servers/${sid}/view`)
    check('…once it has exited, the Admin is refused like any non-member', 404, (await http(AD.cookie, 'DELETE', `${rb}/bans/${lookBans[1].id}`)).status)
    check('the Principal lifts a look’s ban and the Provost’s', [204, 204], [(await http(O.cookie, 'DELETE', `${rb}/bans/${lookBans[1].id}`)).status, (await http(O.cookie, 'DELETE', `${rb}/bans/${provostBans[2].id}`)).status])
    check('the Provost changes and lifts their own', [200, 204], [(await http(Mi.cookie, 'PATCH', `${rb}/bans/${provostBans[3].id}`, { expiresAt: minute })).status, (await http(Mi.cookie, 'DELETE', `${rb}/bans/${provostBans[3].id}`)).status])
    await http(O.cookie, 'DELETE', `/api/servers/${sid}`)
    users.splice(users.indexOf(gone), 1)
  }

  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  check('bans go with the server', 0, (await query(`select 1 from server_bans where server_id = $1`, [serverId])).length)
  check('the server’s moderation log goes with it (0.10.0 F7: only the deletion and an Admin’s own entries stay)', 0, (await query(`select 1 from audit_log where details->>'server' = 'Mod Server' and category = 'moderation' and actor_id = any($1)`, [[O.id, Mi.id, Mo.id]])).length)
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) {
    for (const s of await query(`select id from servers where owner_id = $1`, [u.id])) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
}
await finish()
