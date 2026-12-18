// Deactivation (5.8) and coming back (1.5): blocked while you own servers,
// signs out everywhere, hides you from member lists, marks your messages;
// a deactivated sign-in reaches only what brings it back: reactivating
// within 30 days, the list of Admins, or accepting an invite.
import { createRequire } from 'node:module'
import {
  check, finish, http, signUp, signIn, deleteAccount, cleanupLeftovers, joinByInvite, connect, emit, listenAll, query, sleep, PASSWORD, setRank,
  takeOverEmail, restoreEmail, emailOn, waitForMail, inbox, clearResetLimits, envVar, REPO, ORIGIN, T } from './helpers.mjs'

const Redis = createRequire(`${REPO}/apps/server/package.json`)('ioredis')

const P = 'it-deact'
await cleanupLeftovers(P)

const O = await signUp(P, 'owner', 'Deact Owner'), D = await signUp(P, 'd', 'Deact Member'), W = await signUp(P, 'w', 'Deact Watcher')
const sockets = []
const deactivatedAt = async () => (await query(`select deactivated_at from "user" where id = $1`, [D.id]))[0]?.deactivated_at
const memberIds = async () => (await http(W.cookie, 'GET', `/api/servers/${serverId}/members`)).json.members.map((m) => m.id)
let serverId, general, mailSaved
const extra = []

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Deact Server' })).json
  serverId = created.server.id; general = created.defaultChannelId
  await joinByInvite(O, serverId, D, W)

  // D says something, and has a pending ownership transfer waiting.
  const ds = await connect(D)
  await emit(ds, 'channel:join', { channelId: general })
  await emit(ds, 'message:send', { channelId: general, content: 'before I go', nonce: crypto.randomUUID() })
  ds.disconnect()
  await setRank(D.id, 'host')
  const asked = await http(O.cookie, 'POST', `/api/servers/${serverId}/transfer`, { toUserId: D.id, phrase: `I relinquish the server unto ${D.name}`, password: PASSWORD })
  check('transfer to D pending', 201, asked.status)

  const ws = await connect(W)
  sockets.push(ws)
  const changed = []
  ws.on('members:changed', (e) => changed.push(e.serverId))
  await sleep(200)

  // ------------------------------------------------------------ deactivating
  const blocked = await http(O.cookie, 'POST', '/api/users/me/deactivate', { password: PASSWORD })
  check('owner must hand off first', [409, ['Deact Server']], [blocked.status, (blocked.json?.ownedServers ?? []).map((s) => s.name)])
  check('wrong password', 403, (await http(D.cookie, 'POST', '/api/users/me/deactivate', { password: 'not-it' })).status)
  const other = await signIn(D.email)
  const res = await http(D.cookie, 'POST', '/api/users/me/deactivate', { password: PASSWORD })
  const until = new Date(res.json?.reactivateUntil)
  check('deactivated, with 30 days to come back', [200, 30], [res.status, Math.round((until - new Date(await deactivatedAt())) / 86_400_000)])
  check('signed out everywhere', [401, 401], [(await http(D.cookie, 'GET', '/api/servers')).status, (await http(other.cookie, 'GET', '/api/servers')).status])
  check('hidden from member lists', false, (await memberIds()).includes(D.id))
  await sleep(300)
  check('members hear members:changed', true, changed.includes(serverId))
  const history = (await http(W.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).json.messages
  check('their messages stay, marked deactivated', [true, 'before I go'], [history[0]?.author?.deactivated, history[0]?.content])
  check('transfer to them declined', 'declined', (await query(`select status from ownership_transfers where to_user_id = $1 order by created_at desc limit 1`, [D.id]))[0]?.status)
  check('still a member underneath', 1, Number((await query(`select count(*) from server_members where user_id = $1 and server_id = $2`, [D.id, serverId]))[0].count))

  // ------------------------------------------------------------ signed in while deactivated
  const back = await signIn(D.email)
  check('can still sign in', 200, back.status)
  check('the session says deactivated', true, !!(await http(back.cookie, 'GET', '/api/auth/me')).json?.user?.deactivatedAt)
  const refused = await http(back.cookie, 'GET', '/api/servers')
  check('everything else refuses', [403, 'Deactivated'], [refused.status, refused.json?.error])
  // …the Front page's search settings and its preview too, which asked only their own rule until 0.10.0 (K2)
  check('…the Front page\'s search settings and preview included', [[403, 'Deactivated'], [403, 'Deactivated']],
    await Promise.all(['/api/instance/search', '/api/instance/front-page'].map((p) => http(back.cookie, 'GET', p).then((r) => [r.status, r.json?.error]))))
  check('no live connection', 'Deactivated', await connect(back).then((s) => { s.disconnect(); return 'connected' }, (e) => e.message))
  const admins = (await http(back.cookie, 'GET', '/api/instance/admins')).json?.admins ?? []
  check('can see who the Admins are', true, admins.some((a) => a.roleName === 'Creator'))
  check('signed out: no admin list', 401, (await http(null, 'GET', '/api/instance/admins')).status)

  const reactivated = await http(back.cookie, 'POST', '/api/users/me/reactivate')
  check('reactivate within 30 days', [200, true], [reactivated.status, reactivated.json?.reactivated])
  check('back in: servers load', 200, (await http(back.cookie, 'GET', '/api/servers')).status)
  check('listed again', true, (await memberIds()).includes(D.id))
  check('reactivating an active account is a no-op', false, (await http(back.cookie, 'POST', '/api/users/me/reactivate')).json?.reactivated)

  // ------------------------------------------------------------ after the window
  await http(back.cookie, 'POST', '/api/users/me/deactivate', { password: PASSWORD })
  await query(`update "user" set deactivated_at = now() - interval '31 days' where id = $1`, [D.id])
  const late = await signIn(D.email)
  check('after 30 days: cannot reactivate yourself', 403, (await http(late.cookie, 'POST', '/api/users/me/reactivate')).status)
  const code = (await http(O.cookie, 'POST', `/api/servers/${serverId}/invites`, {})).json.invite.code
  const viaInvite = await http(late.cookie, 'POST', `/api/invites/${code}/accept`)
  check('a new invite brings the whole account back', [200, null], [viaInvite.status, await deactivatedAt()])
  check('servers load again', 200, (await http(late.cookie, 'GET', '/api/servers')).status)
  D.cookie = late.cookie

  // ------------------------------------------------------------ an Admin deactivates someone
  await setRank(W.id, 'admin')
  check('Admins see the version running', true, typeof (await http(W.cookie, 'GET', '/api/instance/me')).json?.version === 'string')
  check('…others don\'t', undefined, (await http(O.cookie, 'GET', '/api/instance/me')).json?.version)
  check('not without the permission', 403, (await http(O.cookie, 'POST', `/api/instance/users/${D.id}/deactivate`)).status)
  check('not a Master who owns servers', 409, (await http(W.cookie, 'POST', `/api/instance/users/${O.id}/deactivate`)).status)
  // The Users page's list of what someone owns (0.9.13): each server by id and name, with its members
  const owned = (await http(W.cookie, 'GET', `/api/instance/users/${O.id}`)).json.user
  check('the Users page has what a Master owns, with its members',
    [['Deact Server'], serverId, 'Deact Server', (await query(`select count(*)::int as n from server_members where server_id = $1`, [serverId]))[0].n],
    [owned.owns, owned.ownedServers?.[0]?.id, owned.ownedServers?.[0]?.name, owned.ownedServers?.[0]?.memberCount])
  const byAdmin = await http(W.cookie, 'POST', `/api/instance/users/${D.id}/deactivate`)
  check('an Admin deactivates them', [204, true], [byAdmin.status, !!(await deactivatedAt())])
  check('…signed out', 401, (await http(D.cookie, 'GET', '/api/servers')).status)
  check('…audited', 1, (await query(`select count(*)::int as n from audit_log where action = 'user.deactivate' and target_user_id = $1 and actor_id = $2`, [D.id, W.id]))[0].n)
  check('…not twice', 409, (await http(W.cookie, 'POST', `/api/instance/users/${D.id}/deactivate`)).status)
  const listed = (await http(W.cookie, 'GET', '/api/instance/users')).json.users
  check('…and the list has the same server for its Master', [serverId], listed.find((u) => u.id === O.id)?.ownedServers?.map((s) => s.id))
  check('the users list says by an Admin, and who confirmed their email', [true, false, 'boolean'],
    [listed.find((u) => u.id === D.id)?.deactivatedByAdmin, listed.find((u) => u.id === W.id)?.deactivatedByAdmin, typeof listed.find((u) => u.id === D.id)?.emailVerified])
  const benched = await signIn(D.email)
  check('they can\'t reactivate themselves', 403, (await http(benched.cookie, 'POST', '/api/users/me/reactivate')).status)
  const code2 = (await http(O.cookie, 'POST', `/api/servers/${serverId}/invites`, {})).json.invite.code
  check('…nor come back through an invite', [403, true], [(await http(benched.cookie, 'POST', `/api/invites/${code2}/accept`)).status, !!(await deactivatedAt())])
  check('an Admin restores them', 204, (await http(W.cookie, 'POST', `/api/instance/users/${D.id}/restore`)).status)
  check('…and they\'re back', [200, null], [(await http(benched.cookie, 'GET', '/api/servers')).status, (await query(`select deactivated_by from "user" where id = $1`, [D.id]))[0].deactivated_by])
  D.cookie = benched.cookie

  // ------------------------------------------------------------ a deactivated account changes nothing of itself (0.10.0 F9)
  // "W0-4, extended": its session reached Better Auth's account paths. Ten accounts an Admin deactivated for abuse, each
  // signed in again (the Reactivate page's session), each at once: rename, change email, connect a provider, add a
  // passkey, turn on 2FA
  mailSaved = await takeOverEmail()
  await emailOn(`Slandr Test <no-reply-${T}@test.local>`)
  await clearResetLimits()
  const linkIn = (mail) => mail?.text.match(/https?:\/\/\S+\/verify-email\?\S+/)?.[0]
  const abusers = []
  for (let i = 0; i < 10; i++) abusers.push(await signUp(P, `ab${i}`, `Abuser ${i}`, { host: false }))
  // One asked to change its email before it was deactivated: the link is in the new address's inbox
  const early = `${P}-early-${T}@test.local`
  check('(one asks to change its email first)', 200, (await http(abusers[0].cookie, 'POST', '/api/auth/change-email', { newEmail: early, password: PASSWORD, callbackURL: `${ORIGIN}/verified?changed=1` })).status)
  const earlyMail = await waitForMail(early)
  for (const u of abusers) {
    await http(W.cookie, 'POST', `/api/instance/users/${u.id}/deactivate`, { forAbuse: true, reason: 'spam' })
    u.cookie = (await signIn(u.email)).cookie
    extra.push(u)
  }
  const moved = (i) => `${P}-moved${i}-${T}@test.local`
  const paths = (u, i) => [
    http(u.cookie, 'POST', '/api/auth/update-user', { name: 'renamed' }),
    http(u.cookie, 'POST', '/api/auth/change-email', { newEmail: moved(i), password: PASSWORD, callbackURL: `${ORIGIN}/verified?changed=1` }),
    http(u.cookie, 'POST', '/api/auth/link-social', { provider: 'discord', callbackURL: `${ORIGIN}/settings/security` }),
    http(u.cookie, 'GET', '/api/auth/passkey/generate-register-options'),
    http(u.cookie, 'POST', '/api/auth/two-factor/enable', { password: PASSWORD }),
  ]
  const fifty = await Promise.all(abusers.flatMap(paths))
  check('10 deactivated accounts × 5 account paths at once: 50 × 403 DEACTIVATED, in requireAuth\'s words',
    Array(50).fill([403, 'DEACTIVATED', 'This account is deactivated.']), fifty.map((r) => [r.status, r.json?.code, r.json?.message]))
  const rows = await query(`select name, email, two_factor_enabled from "user" where id = any($1) order by name`, [abusers.map((u) => u.id)])
  check('…every name and email as it was, no 2FA', abusers.map((u) => [u.name, u.email, false]).sort(), rows.map((r) => [r.name, r.email, !!r.two_factor_enabled]))
  await sleep(800)
  check('…no change-email link mailed', 0, (await Promise.all(abusers.map((u, i) => inbox(moved(i))))).flat().length)
  // (counted against nothing: the check comes before the path's limit; measured with RATE_LIMITS=on)
  const redis = new Redis(envVar('REDIS_URL'))
  const counted = (await Promise.all(abusers.flatMap((u) => ['authAccount', 'changeEmail', 'linkSocial'].map((n) => redis.exists(`limit:${n}:${u.id}`))))).reduce((a, b) => a + b, 0)
  redis.disconnect()
  check('…and nothing counted against their limits', 0, counted)
  // The link mailed before the deactivation changes nothing now
  const opened = await fetch(linkIn(earlyMail[0]), { redirect: 'manual' })
  check('a change-email link mailed before the deactivation: /verified says it doesn’t work, and the email stays',
    [302, `${ORIGIN}/verified?error=DEACTIVATED`, abusers[0].email], [opened.status, opened.headers.get('location'), (await query(`select email from "user" where id = $1`, [abusers[0].id]))[0].email])
  // …and what stays open to them: the session, a new password, signing out, deleting the account
  const sessions = await Promise.all(abusers.map((u) => http(u.cookie, 'GET', '/api/auth/get-session')))
  check('…each still reads its session', Array(10).fill([200, true]), sessions.map((r) => [r.status, !!r.json?.user?.deactivatedAt]))
  const passwords = await Promise.all(abusers.map((u) => http(u.cookie, 'POST', '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: `${PASSWORD}-new` })))
  check('…changes its password', Array(10).fill(200), passwords.map((r) => r.status))
  const second = await Promise.all(abusers.map((u) => http(null, 'POST', '/api/auth/sign-in/email', { email: u.email, password: `${PASSWORD}-new` }).then((r) => r.setCookie.map((c) => c.split(';')[0]).join('; '))))
  check('…signs out', Array(10).fill(200), (await Promise.all(second.map((c) => http(c, 'POST', '/api/auth/sign-out')))).map((r) => r.status))
  const deleted = await Promise.all(abusers.map((u) => http(u.cookie, 'POST', '/api/auth/delete-user', { password: `${PASSWORD}-new` })))
  check('…and deletes its account', [Array(10).fill(200), 0], [deleted.map((r) => r.status), (await query(`select count(*)::int as n from "user" where id = any($1)`, [abusers.map((u) => u.id)]))[0].n])
  extra.length = 0

  // Someone who deactivated their own account is refused too (F9-D1), until they come back
  const selfie = await signUp(P, 'selfie', 'Selfie Self', { host: false })
  extra.push(selfie)
  await http(selfie.cookie, 'POST', '/api/users/me/deactivate', { password: PASSWORD })
  selfie.cookie = (await signIn(selfie.email)).cookie
  check('a self-deactivated account can’t rename itself', [403, 'DEACTIVATED'], (({ status, json }) => [status, json?.code])(await http(selfie.cookie, 'POST', '/api/auth/update-user', { name: 'Hidden' })))
  check('…until it reactivates', [200, 200, 'Back Again'], [(await http(selfie.cookie, 'POST', '/api/users/me/reactivate')).status,
    (await http(selfie.cookie, 'POST', '/api/auth/update-user', { name: 'Back Again' })).status, (await query(`select name from "user" where id = $1`, [selfie.id]))[0].name])
  // …and an active account's paths work as before
  const fine = await signUp(P, 'fine', 'Fine Active', { host: false })
  extra.push(fine)
  const open = await Promise.all(paths(fine, 99))
  check('an active account: renamed, a change-email link, register options, 2FA set up; connecting isn’t refused as deactivated',
    [200, 200, 200, 200, true], [open[0].status, open[1].status, open[3].status, open[4].status, open[2].json?.code !== 'DEACTIVATED'])

  // Restore brings back the account's bots and tells its servers' members, for a plain and an abuse deactivation (0.10.0
  // F9b's reader's probe, kept as a guard since the seams batch: Restore lifts in one transaction and reactivates after).
  // W, an Admin here, deactivates and restores: as the ban's maker it may lift it (F9b), on any instance
  for (const forAbuse of [false, true]) {
    const A = await signUp(P, `rb-owner${+forAbuse}`, 'Restore Owner'), RW = await signUp(P, `rb-watch${+forAbuse}`, 'Restore Watcher')
    extra.push(A, RW)
    const sid = (await http(RW.cookie, 'POST', '/api/servers', { name: 'Bots Back' })).json.server.id
    await joinByInvite(RW, sid, A)
    const bot = (await http(A.cookie, 'POST', '/api/bots', { name: 'Back Bot' })).json.bot
    const d = await http(W.cookie, 'POST', `/api/instance/users/${A.id}/deactivate`, forAbuse ? { forAbuse: true, reason: 'suite' } : {})
    const botOff = (await query(`select deactivated_at is not null as off from "user" where id = $1`, [bot.id]))[0]?.off
    const s = listenAll(await connect(RW))
    sockets.push(s)
    await sleep(300)
    const r = await http(W.cookie, 'POST', `/api/instance/users/${A.id}/restore`)
    await sleep(500)
    const rows = await query(`select id, deactivated_at is null as on from "user" where id = any($1)`, [[A.id, bot.id]])
    const heard = s.heard.filter(([e, p]) => e === 'members:changed' && p.serverId === sid).length
    check(`Restore after ${forAbuse ? 'an abuse' : 'a plain'} deactivation: deactivated 204 (its bot with it), Restore 204, the account and its bot active again, a member told (members:changed)`,
      [204, true, 204, true, true, true], [d.status, botOff, r.status, rows.find((x) => x.id === A.id)?.on, rows.find((x) => x.id === bot.id)?.on, heard >= 1])
    await http(RW.cookie, 'DELETE', `/api/servers/${sid}`)
  }

  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
} catch (err) {
  check('suite completed', true, String(err))
} finally {
  for (const s of sockets) s.disconnect()
  await query(`update "user" set deactivated_at = null, deactivated_by = null where id = $1`, [D.id])
  await setRank(W.id, 'user')
  if (mailSaved) await restoreEmail(mailSaved)
  for (const u of extra) if ((await deleteAccount(u)).status !== 200) await deleteAccount({ ...u, cookie: (await signIn(u.email)).cookie })
  for (const u of [O, W]) await deleteAccount(u)
  await deleteAccount(await signIn(D.email))
}
await finish()
