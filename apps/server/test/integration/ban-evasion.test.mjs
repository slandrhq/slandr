// Ban evasion (0.9.18, part four). A ban keeps, never shown to anyone, HMACs of the banned account's normalized email,
// its sign-in accounts, its devices' marks and its sessions' network addresses. An account matching someone banned
// from a server, joining it, is held as the new-member wait holds (no posting, listening only in voice) when an email,
// a sign-in account or a device matches, and only flagged when a network address alone does; the moderators see "may
// belong to someone banned here" (when, by whom, the reason, strong or weak, never which signal) with Ban and Let in.
// Lifting a ban takes its signals and matches with it; an address goes 90 days after it was last used. Across the
// instance: an account an Admin deactivates for abuse keeps its email, sign-in accounts and devices: signing up again
// with that email (however it's dressed up) or sign-in account is refused, and its device flags a new account to the
// Admins; restoring the account lifts it. The person's own data download says what is kept because of a ban.
import { spawnSync } from 'node:child_process'
import { unzipSync, strFromU8 } from 'fflate'
import {
  BASE, MAILPIT_SMTP, ORIGIN, PASSWORD, REPO, T, check, cleanupLeftovers, connect, cookieOf, deleteAccount, deleteInvite, emailOn, emit, envVar, finish, fixtureInvite, http, jar, restoreEmail, takeOverEmail,
  joinByInvite, lkJoined, query, setRank, signIn, signUp, sleep, startMockOidc, checkAnswer } from './helpers.mjs'

const P = 'it-evade'
await cleanupLeftovers(P)
// Accounts on made-up Gmail addresses (the normalization's cases) aren't under the prefix: removed by hand
const GMAIL = `itevade%@gmail.com`
const gone = async () => {
  for (const { id } of await query(`select id from "user" where email like $1 or email like 'itevade%@googlemail.com'`, [GMAIL])) {
    await query(`delete from audit_log where actor_id = $1 or target_user_id = $1`, [id])
    await query(`delete from "user" where id = $1`, [id])
  }
}
await gone()

/**
 * Sign up with an exact address, from a network address: the proxy's X-Forwarded-For, which the server under test believes
 * from this machine (0.10.0, S123: TRUST_PROXY=true, or one naming 127.0.0.1, as CI's is; X-Real-IP is read by nothing now)
 */
async function signUpAs(email, name, ip) {
  const invite = await fixtureInvite()
  const res = await fetch(`${BASE}/api/auth/sign-up/email`, {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...(ip && { 'X-Forwarded-For': ip }), ...(await checkAnswer('sign-up', ip ? { 'X-Forwarded-For': ip } : {})) },
    body: JSON.stringify({ email, password: PASSWORD, name, inviteCode: invite.code, acceptAbout: true }),
  })
  await deleteInvite(invite.id)
  const json = await res.json().catch(() => null)
  if (res.status !== 200) return { status: res.status, json }
  await query(`update "user" set tips_seen = 'home' where id = $1`, [json.user.id])
  return { status: 200, id: json.user.id, email, name, cookie: cookieOf({ setCookie: res.headers.getSetCookie() }) }
}
// The address cases need a server that believes this suite's X-Forwarded-For: without it every session keeps 127.0.0.1,
// which ban evasion drops, so say which setting is missing and stop (0.10.0, S123) rather than fail three cases and crash
{
  const probe = await signUpAs(`${P}-probe-${T}@test.local`, 'Pat Probe', '203.0.113.9')
  const kept = probe.id ? (await query(`select ip_address from session where user_id = $1`, [probe.id]))[0]?.ip_address ?? null : null
  if (probe.id) await deleteAccount(probe)
  if (kept !== '203.0.113.9') {
    check('the server under test believes X-Forwarded-For from this machine (TRUST_PROXY=127.0.0.1, or true, in its environment)', '203.0.113.9', kept)
    console.log('STOP  set TRUST_PROXY=127.0.0.1 in the server\'s environment (the root .env.example has it), restart it, and run this suite again')
    await gone()
    await finish()
  }
}
const mark = (n) => `dev${String(n).padStart(3, '0')}${T}markmarkmark`
const device = (u, m) => http(u.cookie, 'POST', '/api/users/me/device', { mark: m })

const users = []
const sockets = []
let serverId
let provider
const voiceOn = (await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled && !!envVar('LIVEKIT_API_KEY')
try {
  const O = await signUp(P, 'owner', 'Theo Owner')
  users.push(O)
  const ivoEmail = `itevadeivo${T}@gmail.com`
  const Ivo = await signUpAs(ivoEmail, 'Ivo T', '203.0.113.10')
  check('the account to be banned signs up', 200, Ivo.status)
  users.push(Ivo)
  // Its address confirmed: only a confirmed email is kept by a ban
  await query(`update "user" set email_verified = true where id = $1`, [Ivo.id])

  // ------------------------------------------------------------ the device mark
  const M1 = mark(1)
  check('a device sends its mark', 204, (await device(Ivo, M1)).status)
  check('only a mark: a random id, nothing else', [400, 400], [(await device(Ivo, 'short')).status, (await device(Ivo, 'no spaces allowed in a mark here')).status])
  const [sess] = await query(`select device_mark from session where user_id = $1`, [Ivo.id])
  check('the session keeps an HMAC of it, never the mark itself', [true, false], [/^[A-Za-z0-9_-]{43}$/.test(sess.device_mark ?? ''), sess.device_mark === M1])

  serverId = (await http(O.cookie, 'POST', '/api/servers', { name: `Evade ${T}` })).json.server.id
  const general = (await http(O.cookie, 'GET', `/api/servers/${serverId}/channels`)).json.channels.find((c) => c.type === 'text').id
  await joinByInvite(O, serverId, Ivo)
  // A sign-in account of Ivo's (Discord): what Sign in with Discord leaves
  await query(`insert into account (id, account_id, provider_id, user_id, created_at, updated_at) values ($1, $2, 'discord', $3, now(), now())`, [`itevade-acc-${T}`, `disc-${T}`, Ivo.id])

  // ------------------------------------------------------------ what a ban keeps
  check('Ivo is banned', 204, (await http(O.cookie, 'PUT', `/api/servers/${serverId}/bans/${Ivo.id}`, { reason: 'spam links' })).status)
  const kept = await query(`select kind, value from ban_signals where server_id = $1 and user_id = $2 order by kind`, [serverId, Ivo.id])
  check('the ban keeps the email, the sign-in account, the device and the network address', ['address', 'device', 'email', 'provider'], [...new Set(kept.map((k) => k.kind))])
  const raw = JSON.stringify(kept)
  check('as HMACs: no email, mark, provider id or address in them', [false, false, false, false, false],
    [raw.includes('itevade'), raw.includes(M1), raw.includes(`disc-${T}`), raw.includes('203.0.113'), raw.includes('gmail')])
  const bans = await http(O.cookie, 'GET', `/api/servers/${serverId}/bans`)
  // With where it stands in its yearly review (0.9.21), nothing of what it keeps
  // (and, since 0.10.0 F9, whether whoever asks may change or lift it: canChange, with cantChange's words when not)
  check('the Bans page shows the ban and its review, with nothing of what it keeps', [['bannedBy', 'canChange', 'createdAt', 'expiresAt', 'keptAt', 'keptBy', 'keptReason', 'reason', 'reviewDueAt', 'signalsDroppedAt', 'user'], false],
    [Object.keys(bans.json.bans[0]).sort(), JSON.stringify(bans.json).includes(kept[0].value)])

  const socketOf = {}
  const post = (u, content) => emit(socketOf[u.id], 'message:send', { channelId: general, content, nonce: crypto.randomUUID() })
  const live = async (u) => { socketOf[u.id] = await connect(u); sockets.push(socketOf[u.id]); await emit(socketOf[u.id], 'channel:join', { channelId: general }) }
  const matches = async () => (await http(O.cookie, 'GET', `/api/servers/${serverId}/ban-matches`)).json.matches
  const limits = async (u) => (await http(u.cookie, 'GET', `/api/servers/${serverId}/me/limits`)).json

  // ------------------------------------------------------------ a device holds
  const D = await signUpAs(`${P}-d-${T}@test.local`, 'Dee New', '198.51.100.20')
  users.push(D)
  await device(D, M1)
  const modHeard = []
  await live(O)
  socketOf[O.id].on('reports:changed', (e) => modHeard.push(e))
  const joined = await joinByInvite(O, serverId, D)
  check('someone on the banned account’s device joins: they aren’t refused', 200, joined[0].status)
  await live(D)
  await sleep(300)
  check('…the moderators hear of it', true, modHeard.some((e) => e.serverId === serverId))
  const dPost = await post(D, 'hello again')
  check('…but they can’t post: a moderator looks first', [false, 'HELD_MEMBER'], [dPost.success, dPost.code])
  check('…and their composer knows, with no end time', [true, null], [(await limits(D)).heldForModerators, (await limits(D)).newMemberUntil])
  let list = await matches()
  check('the moderators see “may belong to someone banned here”: who, when, by whom, why, strong', [1, D.id, 'strong', Ivo.id, 'Ivo T', 'spam links', O.id],
    [list.length, list[0]?.member.id, list[0]?.strength, list[0]?.ban.user.id, list[0]?.ban.user.name, list[0]?.ban.reason, list[0]?.ban.bannedBy?.id])
  check('never which signal matched, nor any signal', [false, false, false, false],
    [JSON.stringify(list).includes('device'), JSON.stringify(list).includes('kind'), JSON.stringify(list).includes(kept[0].value), JSON.stringify(list).includes('email')])
  check('only for Ban members', 403, (await http(D.cookie, 'GET', `/api/servers/${serverId}/ban-matches`)).status)
  check('Reports’ Held counts the member', true, (await http(O.cookie, 'GET', `/api/servers/${serverId}/reports`)).json.held >= 1)
  const home = (await http(O.cookie, 'GET', '/api/users/me/held')).json.servers.find((x) => x.serverId === serverId)
  check('…and so does Home’s Waiting for moderators', 1, home?.members)
  check('held, they can’t use the server to start a conversation, send a friend request, or set a nickname', [403, 404, 403, true],
    [(await http(D.cookie, 'POST', '/api/dms', { userId: O.id })).status, (await http(D.cookie, 'POST', '/api/friends/requests', { userId: O.id })).status,
      ...await http(D.cookie, 'PUT', `/api/servers/${serverId}/profiles/me`, { nickname: 'Dee again' }).then((r) => [r.status, /moderator looks/.test(r.json.message)])])

  if (voiceOn) {
    const call = (await http(O.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'call', type: 'voice' })).json.channel
    const tok = await http(D.cookie, 'POST', `/api/servers/${serverId}/channels/${call.id}/voice`, {})
    check('in voice they listen: no microphone, camera or screen, held with no end time', [200, false, false, true, null],
      [tok.status, tok.json.canSpeak, tok.json.canVideo, tok.json.wait?.held, tok.json.wait?.until])
    await lkJoined(call.id, D)
    check('a camera waits too, saying why', [403, true], await http(D.cookie, 'POST', `/api/servers/${serverId}/channels/${call.id}/voice/camera`).then((r) => [r.status, /moderator/.test(r.json.message)]))
    await http(O.cookie, 'DELETE', `/api/servers/${serverId}/channels/${call.id}`)
  } else console.log('SKIP  a held member listening in voice (voice is off)')

  // Let in
  const dHeard = []
  socketOf[D.id].on('server:onboarding', (e) => dHeard.push(e))
  check('Let in: only Ban members', 403, (await http(D.cookie, 'POST', `/api/servers/${serverId}/ban-matches/${list[0].id}/let-in`)).status)
  check('Let in', 204, (await http(O.cookie, 'POST', `/api/servers/${serverId}/ban-matches/${list[0].id}/let-in`)).status)
  check('…answered once', 404, (await http(O.cookie, 'POST', `/api/servers/${serverId}/ban-matches/${list[0].id}/let-in`)).status)
  await sleep(300)
  check('let in: they may message people from the server again', 201, (await http(D.cookie, 'POST', '/api/dms', { userId: O.id })).status)
  check('let in: they post, and their composer is told', [true, false, true], [(await post(D, 'thanks')).success, (await limits(D)).heldForModerators, dHeard.some((e) => e.serverId === serverId)])
  check('…the card is gone, and the audit log says who let them in', [0, 1],
    [(await matches()).length, (await query(`select 1 from audit_log where server_id = $1 and action = 'member.let-in' and target_user_id = $2 and actor_id = $3`, [serverId, D.id, O.id])).length])
  check('…naming who was let in, never who they may be', [false], [JSON.stringify((await query(`select details from audit_log where action = 'member.let-in' and target_user_id = $1`, [D.id]))[0]?.details ?? {}).includes('Ivo')])
  await query(`delete from server_members where server_id = $1 and user_id = $2`, [serverId, D.id])
  await joinByInvite(O, serverId, D)
  check('let in once, not held again for that ban when they come back', [false, 0], [(await limits(D)).heldForModerators, (await matches()).length])

  // ------------------------------------------------------------ an email holds, however it's dressed up
  const E = await signUpAs(`itevade.ivo${T}+again@googlemail.com`, 'Evie Alt', '198.51.100.30')
  users.push(E)
  await joinByInvite(O, serverId, E)
  list = await matches()
  check('the same Gmail mailbox (dots, a +tag, googlemail.com) holds', [true, 'strong'], [(await limits(E)).heldForModerators, list.find((m) => m.member.id === E.id)?.strength])
  // Ban, from the card: the ban itself
  check('Ban from the card is the ban', 204, (await http(O.cookie, 'PUT', `/api/servers/${serverId}/bans/${E.id}`, { reason: 'again' })).status)
  check('…the card is answered, and the new ban keeps its own', [false, true],
    [(await matches()).some((m) => m.member.id === E.id), (await query(`select 1 from ban_signals where server_id = $1 and user_id = $2`, [serverId, E.id])).length > 0])

  // ------------------------------------------------------------ a sign-in account holds
  const Pv = await signUpAs(`${P}-pv-${T}@test.local`, 'Pax Other', '198.51.100.40')
  users.push(Pv)
  // Ivo's Discord, connected to another account now (taken off Ivo's first)
  await query(`delete from account where id = $1`, [`itevade-acc-${T}`])
  await query(`insert into account (id, account_id, provider_id, user_id, created_at, updated_at) values ($1, $2, 'discord', $3, now(), now())`, [`itevade-acc2-${T}`, `disc-${T}`, Pv.id])
  await joinByInvite(O, serverId, Pv)
  check('the banned account’s Discord on another account holds', true, (await limits(Pv)).heldForModerators)

  // ------------------------------------------------------------ an address alone only flags
  const W = await signUpAs(`${P}-w-${T}@test.local`, 'Wren Housemate', '203.0.113.10')
  users.push(W)
  await live(W)
  await joinByInvite(O, serverId, W)
  const flag = (await matches()).find((m) => m.member.id === W.id)
  check('the same network address alone: flagged as weak, not held', ['weak', false, true], [flag?.strength, (await limits(W)).heldForModerators, (await post(W, 'hi from the same house')).success])
  check('Dismiss (Let in) puts the flag away', [204, false],
    [(await http(O.cookie, 'POST', `/api/servers/${serverId}/ban-matches/${flag.id}/let-in`)).status, (await matches()).some((m) => m.member.id === W.id)])
  await device(W, M1)
  check('a weak match dismissed is raised again, as strong, when a strong signal turns up', [true, 'strong'], [(await limits(W)).heldForModerators, (await matches()).find((m) => m.member.id === W.id)?.strength])
  await http(O.cookie, 'POST', `/api/servers/${serverId}/ban-matches/${(await matches()).find((m) => m.member.id === W.id).id}/let-in`)

  // ------------------------------------------------------------ a device heard of after the join (a sign-up through an invite)
  const L = await signUpAs(`${P}-l-${T}@test.local`, 'Lou Later', '198.51.100.50')
  users.push(L)
  await joinByInvite(O, serverId, L)
  check('joined with nothing known: not held', false, (await limits(L)).heldForModerators)
  await device(L, M1)
  check('its device arrives within the day: held from then', true, (await limits(L)).heldForModerators)

  // ------------------------------------------------------------ an unconfirmed email frames nobody
  const janeEmail = `itevadejane${T}@gmail.com`
  const troll = await signUpAs(`itevade.jane${T}+troll@gmail.com`, 'Troll Jane', '198.51.100.70')
  users.push(troll)
  await joinByInvite(O, serverId, troll)
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/bans/${troll.id}`, { reason: 'framing' })
  check('a ban keeps no unconfirmed email', 0, (await query(`select 1 from ban_signals where server_id = $1 and user_id = $2 and kind = 'email'`, [serverId, troll.id])).length)
  const jane = await signUpAs(janeEmail, 'Jane Real', '198.51.100.71')
  users.push(jane)
  await query(`update "user" set email_verified = true where id = $1`, [jane.id])
  await joinByInvite(O, serverId, jane)
  check('the real owner of that address joins and isn’t held', false, (await limits(jane)).heldForModerators)

  // ------------------------------------------------------------ deleting the account doesn't end the ban
  const twoEmail = `itevadetwo${T}@gmail.com`
  const Two = await signUpAs(twoEmail, 'Ivo Two', '203.0.113.30')
  users.push(Two)
  await query(`update "user" set email_verified = true where id = $1`, [Two.id])
  const M4 = mark(4)
  await device(Two, M4)
  await joinByInvite(O, serverId, Two)
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/bans/${Two.id}`, { reason: 'came back twice' })
  check('Delete account can say which servers ban you', [true], [(await http(Two.cookie, 'GET', '/api/users/me/bans')).json.bans.some((b) => b.server === `Evade ${T}`)])
  // Keeping is one transaction, a retry keeps nothing twice, and a kept ban whose account wasn't deleted after all goes
  // back at start-up (Better Auth's own delete failing after beforeDelete)
  const tsx = (code) => spawnSync(process.execPath, ['--import', 'tsx', '-e', `const ev = await import('./src/lib/evasion.ts'); const { getDb, closeDb } = await import('./src/db/index.ts'); ${code}; await closeDb(); process.exit(0)`],
    { cwd: `${REPO}/apps/server`, encoding: 'utf8', env: { ...process.env, DATABASE_URL: envVar('DATABASE_URL'), WHO: Two.id } })
  tsx('await ev.keepBansOfDeleted(getDb(), process.env.WHO)')
  tsx('await ev.keepBansOfDeleted(getDb(), process.env.WHO)')
  check('kept twice (a retry): one kept ban, what it keeps moved to it', [1, 0],
    [(await query(`select 1 from kept_bans where former_user_id = $1`, [Two.id])).length, (await query(`select 1 from ban_signals where user_id = $1`, [Two.id])).length])
  const undo = tsx('console.log(await ev.undoUnfinishedKeptBans(getDb()))')
  check('the account still there: the start-up check puts it back on the ban', [0, 0, true],
    [undo.status, (await query(`select 1 from kept_bans where former_user_id = $1`, [Two.id])).length, (await query(`select 1 from ban_signals where server_id = $1 and user_id = $2`, [serverId, Two.id])).length > 0])
  check('the banned person deletes their account', 200, (await http(Two.cookie, 'POST', '/api/auth/delete-user', { password: PASSWORD })).status)
  const [keptBan] = await query(`select id, name, reason from kept_bans where server_id = $1`, [serverId])
  const keptKinds = (await query(`select distinct kind from ban_signals where kept_ban_id = $1 order by kind`, [keptBan?.id])).map((r) => r.kind)
  check('the ban is kept, with the name the account had, its email and device, no address', ['Ivo Two', 'came back twice', ['device', 'email']], [keptBan?.name, keptBan?.reason, keptKinds])
  const bansNow = (await http(O.cookie, 'GET', `/api/servers/${serverId}/bans`)).json
  check('the Bans page lists it as a deleted account', [true, false], [bansNow.deleted?.some((b) => b.name === 'Ivo Two'), bansNow.bans.some((b) => b.user.name === 'Ivo Two')])
  const back = await signUpAs(twoEmail, 'Ivo Again', '198.51.100.80')
  users.push(back)
  await query(`update "user" set email_verified = true where id = $1`, [back.id])
  await device(back, M4)
  await joinByInvite(O, serverId, back)
  const backCard = (await matches()).find((m) => m.member.id === back.id)
  check('the same email on the same browser joins: held, the card says a deleted account', [true, 'strong', true, null, 'Ivo Two'],
    [(await limits(back)).heldForModerators, backCard?.strength, backCard?.ban.deleted, backCard?.ban.user.id, backCard?.ban.user.name])
  check('lift the deleted account’s ban', 204, (await http(O.cookie, 'DELETE', `/api/servers/${serverId}/kept-bans/${keptBan.id}`)).status)
  check('…what it kept goes, and whoever it held is let go', [0, 0, false],
    [(await query(`select 1 from kept_bans where id = $1`, [keptBan.id])).length, (await query(`select 1 from ban_signals where kept_ban_id = $1`, [keptBan.id])).length, (await limits(back)).heldForModerators])

  // ------------------------------------------------------------ the person's own data download
  const ivoIn = await signIn(ivoEmail)
  check('the banned person starts their download', 202, (await http(ivoIn.cookie, 'POST', '/api/users/me/export')).status)
  let ready = null
  for (let i = 0; i < 40 && !ready; i++) { await sleep(500); const e = (await http(ivoIn.cookie, 'GET', '/api/users/me/export')).json.export; if (e?.status === 'ready') ready = e }
  const zipRes = await fetch(`${BASE}/api/users/me/export/download`, { headers: { Cookie: ivoIn.cookie, Origin: ORIGIN } })
  const files = unzipSync(new Uint8Array(await zipRes.arrayBuffer()))
  const keptFile = files['kept-because-of-a-ban.json'] ? JSON.parse(strFromU8(files['kept-because-of-a-ban.json'])) : null
  check('it says what is kept because of a ban: where, what and until when, not the values', [true, `Evade ${T}`, true, false],
    [!!keptFile, keptFile?.bans[0]?.where, /lifted/.test(keptFile?.bans[0]?.until ?? ''), JSON.stringify(keptFile ?? {}).includes(kept[0].value)])
  check('…and the README lists it', true, strFromU8(files['README.txt'] ?? new Uint8Array()).includes('kept-because-of-a-ban.json'))

  // ------------------------------------------------------------ the 90-day prune
  await query(`update ban_signals set seen_at = now() - interval '91 days' where server_id = $1 and user_id = $2 and kind = 'address'`, [serverId, Ivo.id])
  const prune = spawnSync(process.execPath, ['--import', 'tsx', '-e', `const { pruneAddresses } = await import('./src/lib/evasion.ts'); const { getDb, closeDb } = await import('./src/db/index.ts'); console.log(await pruneAddresses(getDb())); await closeDb(); process.exit(0)`],
    { cwd: `${REPO}/apps/server`, encoding: 'utf8', env: { ...process.env, DATABASE_URL: envVar('DATABASE_URL') } })
  check('an address last used over 90 days ago goes; the rest stay', [0, true, true],
    [prune.status, (await query(`select 1 from ban_signals where server_id = $1 and user_id = $2 and kind = 'address'`, [serverId, Ivo.id])).length === 0,
      (await query(`select 1 from ban_signals where server_id = $1 and user_id = $2 and kind = 'email'`, [serverId, Ivo.id])).length === 1])

  // ------------------------------------------------------------ lifting the ban
  const pvHeard = []
  socketOf[Pv.id] = await connect(Pv); sockets.push(socketOf[Pv.id])
  socketOf[Pv.id].on('server:onboarding', (e) => pvHeard.push(e))
  check('lift Ivo’s ban', 204, (await http(O.cookie, 'DELETE', `/api/servers/${serverId}/bans/${Ivo.id}`)).status)
  await sleep(300)
  check('its signals go with it, and so do the matches', [0, 0],
    [(await query(`select 1 from ban_signals where server_id = $1 and user_id = $2`, [serverId, Ivo.id])).length, (await query(`select 1 from ban_matches where server_id = $1 and banned_user_id = $2`, [serverId, Ivo.id])).length])
  check('whoever it held is let go, and told', [false, false, true], [(await limits(Pv)).heldForModerators, (await limits(L)).heldForModerators, pvHeard.some((e) => e.serverId === serverId)])

  // ------------------------------------------------------------ a ban that ends by itself
  const Z = await signUpAs(`${P}-z-${T}@test.local`, 'Zed Brief', '198.51.100.60')
  users.push(Z)
  await device(Z, mark(2))
  await joinByInvite(O, serverId, Z)
  await http(O.cookie, 'PUT', `/api/servers/${serverId}/bans/${Z.id}`, { expiresAt: new Date(Date.now() + 60_000).toISOString() })
  const Z2 = await signUpAs(`${P}-z2-${T}@test.local`, 'Zed Again', '198.51.100.61')
  users.push(Z2)
  await device(Z2, mark(2))
  await joinByInvite(O, serverId, Z2)
  check('held while the ban with a length lasts', true, (await limits(Z2)).heldForModerators)
  await query(`update server_bans set expires_at = now() - interval '1 second' where server_id = $1 and user_id = $2`, [serverId, Z.id])
  let ended = false
  for (let i = 0; i < 45 && !ended; i++) { await sleep(1000); ended = (await query(`select 1 from server_bans where server_id = $1 and user_id = $2`, [serverId, Z.id])).length === 0 }
  check('the ban ends by itself: its signals go, and the hold with them', [true, 0, false],
    [ended, (await query(`select 1 from ban_signals where server_id = $1 and user_id = $2`, [serverId, Z.id])).length, (await limits(Z2)).heldForModerators])

  // ------------------------------------------------------------ across the instance: deactivated for abuse
  const A = await signUp(P, 'admin', 'Ada Admin')
  users.push(A)
  await setRank(A.id, 'admin')
  A.cookie = (await signIn(A.email)).cookie
  const xEmail = `itevadexan${T}@gmail.com`
  const X = await signUpAs(xEmail, 'Xan Abuser', '192.0.2.5')
  users.push(X)
  await query(`update "user" set email_verified = true where id = $1`, [X.id])
  const M3 = mark(3)
  await device(X, M3)
  await query(`insert into account (id, account_id, provider_id, user_id, created_at, updated_at) values ($1, $2, 'mockid', $3, now(), now())`, [`itevade-accx-${T}`, `xsub-${T}`, X.id])
  check('an Admin deactivates for abuse, with a reason', 204, (await http(A.cookie, 'POST', `/api/instance/users/${X.id}/deactivate`, { forAbuse: true, reason: 'harassment' })).status)
  const xKept = await query(`select kind from ban_signals where server_id is null and user_id = $1 order by kind`, [X.id])
  check('it keeps the email, the sign-in accounts and the devices (no addresses)', ['device', 'email', 'provider'], [...new Set(xKept.map((k) => k.kind))])
  check('…recorded as for abuse', [true, 'harassment'], await query(`select details from audit_log where action = 'user.deactivate' and target_user_id = $1`, [X.id]).then((r) => [r[0]?.details.forAbuse, r[0]?.details.reason]))
  const usersList = (await http(A.cookie, 'GET', `/api/instance/users/${X.id}`)).json.user
  check('the Users page says so', [true, false], [usersList.forAbuse, usersList.flagged])
  const again = await signUpAs(`itevade.x.a.n${T}+new@gmail.com`, 'Xan Again', '192.0.2.6')
  check('signing up again with that email, dressed up, is refused', [403, 'ACCOUNT_REFUSED'], [again.status, again.json?.code])
  check('…and no account was made', 0, (await query(`select 1 from "user" where email = $1`, [`itevade.x.a.n${T}+new@gmail.com`])).length)

  // A device of theirs on a new account flags it to the Admins
  const Y = await signUpAs(`${P}-y-${T}@test.local`, 'Yuri New', '192.0.2.7')
  users.push(Y)
  const adminHeard = []
  const aSock = await connect(A); sockets.push(aSock)
  aSock.on('reports:changed', (e) => adminHeard.push(e))
  await sleep(300)
  await device(Y, M3)
  await sleep(300)
  const flagged = (await http(A.cookie, 'GET', '/api/instance/flagged')).json.flagged
  check('a new account on their device is flagged to the Admins: whose, when, why', [1, Y.id, X.id, 'harassment', A.id],
    [flagged.length, flagged[0]?.account.id, flagged[0]?.ban.user.id, flagged[0]?.ban.reason, flagged[0]?.ban.bannedBy?.id])
  check('…live, counted on Reports, and on the Users page', [true, true, true],
    [adminHeard.some((e) => e.serverId === null), (await http(A.cookie, 'GET', '/api/instance/reports')).json.held >= 1, (await http(A.cookie, 'GET', `/api/instance/users/${Y.id}`)).json.user.flagged])
  check('…never which signal', false, JSON.stringify(flagged).includes('device'))
  check('only for Manage users', 403, (await http(Y.cookie, 'GET', '/api/instance/flagged')).status)
  check('Not them', 204, (await http(A.cookie, 'POST', `/api/instance/flagged/${flagged[0].id}/dismiss`)).status)
  check('…the flag goes, audited', [0, 1], [(await http(A.cookie, 'GET', '/api/instance/flagged')).json.flagged.length,
    (await query(`select 1 from audit_log where action = 'user.flag-dismissed' and target_user_id = $1`, [Y.id])).length])

  // Already signed in on their device when they're deactivated: flagged at once; deactivating that account answers it
  const M6 = mark(6)
  const early = await signUpAs(`${P}-early-${T}@test.local`, 'Early Bird', '192.0.2.40')
  users.push(early)
  await device(early, M6)
  const X3 = await signUpAs(`itevadexthree${T}@gmail.com`, 'Xan Three', '192.0.2.41')
  users.push(X3)
  await device(X3, M6)
  await http(A.cookie, 'POST', `/api/instance/users/${X3.id}/deactivate`, { forAbuse: true })
  check('an account already on their device is flagged as they’re deactivated', true, (await http(A.cookie, 'GET', '/api/instance/flagged')).json.flagged.some((f) => f.account.id === early.id))
  await http(A.cookie, 'POST', `/api/instance/users/${early.id}/deactivate`, {})
  check('…deactivating it answers its flag', [false, 0],
    [(await http(A.cookie, 'GET', '/api/instance/flagged')).json.flagged.some((f) => f.account.id === early.id), (await query(`select 1 from ban_matches where server_id is null and user_id = $1`, [early.id])).length])
  await http(A.cookie, 'POST', `/api/instance/users/${early.id}/restore`)
  await http(A.cookie, 'POST', `/api/instance/users/${X3.id}/restore`)

  // An unconfirmed email deactivated for abuse locks nobody out
  const troll2 = await signUpAs(`itevade.j.u.n.o${T}+t@gmail.com`, 'Troll Juno', '192.0.2.50')
  users.push(troll2)
  await http(A.cookie, 'POST', `/api/instance/users/${troll2.id}/deactivate`, { forAbuse: true })
  const juno = await signUpAs(`itevadejuno${T}@gmail.com`, 'Juno Real', '192.0.2.51')
  check('its real owner signs up with that address', 200, juno.status)
  if (juno.id) users.push(juno)
  let emailRow = null
  try {
    emailRow = await takeOverEmail()
    await emailOn('slandr@test.local', MAILPIT_SMTP)
    const changeTo = async (email) => http(juno.cookie, 'POST', '/api/auth/change-email', { newEmail: email, password: PASSWORD, callbackURL: `${ORIGIN}/verified?changed=1` })
    check('…and may change her email to another form of it', 200, (await changeTo(`itevade.juno${T}+new@gmail.com`)).status)
    const refused = await changeTo(`itevade.x.a.n${T}+mine@gmail.com`)
    check('but not to a confirmed address of an account deactivated for abuse', [403, 'ACCOUNT_REFUSED'], [refused.status, refused.json?.code])
  } catch (err) { console.log(`SKIP  changing an email (${String(err.message).slice(0, 80)})`) } finally { if (emailRow) await restoreEmail(emailRow) }

  // A deleted account's instance ban stays until an Admin removes it
  const X2 = await signUpAs(`itevadextwo${T}@gmail.com`, 'Xan Two', '192.0.2.60')
  users.push(X2)
  await query(`update "user" set email_verified = true where id = $1`, [X2.id])
  await http(A.cookie, 'POST', `/api/instance/users/${X2.id}/deactivate`, { forAbuse: true, reason: 'spam' })
  // Deleted as its owner's Delete account deletes it (Better Auth's beforeDelete calls keepBansOfDeleted, then the row goes)
  const del = spawnSync(process.execPath, ['--import', 'tsx', '-e', `const { keepBansOfDeleted } = await import('./src/lib/evasion.ts'); const { getDb, closeDb } = await import('./src/db/index.ts'); console.log(await keepBansOfDeleted(getDb(), process.env.WHO)); await closeDb(); process.exit(0)`],
    { cwd: `${REPO}/apps/server`, encoding: 'utf8', env: { ...process.env, DATABASE_URL: envVar('DATABASE_URL'), WHO: X2.id } })
  await query(`delete from "user" where id = $1`, [X2.id])
  if (del.status !== 0) console.log(del.stderr.slice(-400))
  const keptList = (await http(A.cookie, 'GET', '/api/instance/flagged')).json.kept ?? []
  const keptX2 = keptList.find((k) => k.name === 'Xan Two')
  check('deleted, its instance ban is kept, listed for the Admins', [0, true, 'spam'], [del.status, !!keptX2, keptX2?.reason])
  const tryAgain = await signUpAs(`itevade.x.t.w.o${T}+back@gmail.com`, 'Xan Back', '192.0.2.61')
  check('…and keeps refusing that email', [403, 'ACCOUNT_REFUSED'], [tryAgain.status, tryAgain.json?.code])
  check('an Admin removes it', 204, (await http(A.cookie, 'DELETE', `/api/instance/kept-bans/${keptX2?.id}`)).status)
  const after = await signUpAs(`itevade.x.t.w.o${T}+back@gmail.com`, 'Xan Back', '192.0.2.61')
  check('…audited, and the email signs up again', [1, 200], [(await query(`select 1 from audit_log where action = 'user.kept-ban-removed' and details->>'name' = 'Xan Two'`)).length, after.status])
  if (after.id) users.push(after)

  // A sign-in account of theirs can't make a new account (through a real provider sign-in)
  provider = await startMockOidc(4458)
  const restarted = async (want) => {
    const until = Date.now() + 60_000
    await sleep(1500)
    while (Date.now() < until) {
      try { const r = await fetch(`${BASE}/api/instance`); if (r.ok && (await r.json()).instance.signInProviders.some((p) => p.id === 'mockid') === want) return true } catch { /* restarting */ }
      await sleep(500)
    }
    return false
  }
  const Cr = (await query(`select email from "user" where role = 'creator' order by created_at limit 1`))[0]
  const providerSaved = (await query(`select 1 from sign_in_providers where id = 'mockid'`)).length > 0
  if (!providerSaved) {
    const saved = await http(A.cookie, 'POST', '/api/instance/sign-in', { kind: 'oidc', name: 'Mockid', issuer: provider.issuer, clientId: 'slandr', clientSecret: 's3cret' })
    if (saved.status !== 202) console.log(`(saving the mock provider: ${saved.status} ${JSON.stringify(saved.json)})`)
    await restarted(true)
  }
  if (Cr && (await restarted(true))) {
    // Taken off Xan's account, as if unconnected: the identity the instance keeps is all that knows it
    await query(`delete from account where id = $1`, [`itevade-accx-${T}`])
    const invite = await fixtureInvite()
    const browser = jar()
    provider.mock.who = { sub: `xsub-${T}`, email: `${P}-xnew-${T}@test.local`, email_verified: true, name: 'Xan Provider' }
    const start = browser.take(await http(browser.header, 'POST', '/api/auth/sign-in/social', {
      provider: 'mockid', callbackURL: `${ORIGIN}/`, errorCallbackURL: `${ORIGIN}/sign-in/provider`, requestSignUp: true, additionalData: { inviteCode: invite.code, acceptAbout: true },
    }))
    const page = await fetch(start.json.url, { redirect: 'manual' })
    const back = await fetch(page.headers.get('location'), { redirect: 'manual', headers: { Cookie: browser.header } })
    const error = new URL(back.headers.get('location') ?? 'http://x/').searchParams.get('error')
    check('their sign-in account can’t make a new account', 'account_refused', error)
    check('…no account is left behind, and the invite’s use is given back', [0, 0],
      [(await query(`select 1 from "user" where email = $1`, [`${P}-xnew-${T}@test.local`])).length, (await query(`select use_count from invites where id = $1`, [invite.id]))[0]?.use_count ?? -1])
    await deleteInvite(invite.id)
  } else console.log('SKIP  a refused provider sign-up (the mock provider could not be saved)')

  // Restored: the instance's ban lifts
  A.cookie = (await signIn(A.email)).cookie
  check('restoring the account', 204, (await http(A.cookie, 'POST', `/api/instance/users/${X.id}/restore`)).status)
  check('…takes what it kept, and its flags', [0, 0, 0],
    [(await query(`select 1 from ban_signals where server_id is null and user_id = $1`, [X.id])).length, (await query(`select 1 from instance_bans where user_id = $1`, [X.id])).length,
      (await query(`select 1 from ban_matches where server_id is null and banned_user_id = $1`, [X.id])).length])
  const fresh = await signUpAs(`itevade.x.a.n${T}+new@gmail.com`, 'Xan Again', '192.0.2.6')
  check('…and that email signs up again', 200, fresh.status)
  if (fresh.id) users.push(fresh)
} finally {
  for (const s of sockets) s.disconnect()
  if (provider) {
    const admin = users.find((u) => u.name === 'Ada Admin')
    if (admin && (await query(`select 1 from sign_in_providers where id = 'mockid'`)).length) {
      const c = (await signIn(admin.email)).cookie
      await http(c, 'DELETE', '/api/instance/sign-in/mockid')
      await sleep(4000)
      for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/instance`)).ok) break } catch { /* restarting */ } await sleep(500) }
    }
    provider.close()
    await query(`delete from account where provider_id = 'mockid' and user_id in (select id from "user" where email like $1 or email like $2)`, [`${P}-%@test.local`, GMAIL])
  }
  const owner = users[0]
  if (owner && serverId) await http((await signIn(owner.email)).cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of users) if (u.email?.endsWith('@test.local')) await deleteAccount({ ...u, cookie: (await signIn(u.email)).cookie })
  await gone()
}
await finish()
