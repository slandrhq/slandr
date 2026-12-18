// 0.7.2, About <instance> (the front page since 0.9.18): anyone reads it, only Edit the front page writes
// it, sign-up accepts it once it's written, and after a change editors mark
// as mattering nobody posts, reacts or edits until they accept again.
// When a person accepted it is kept (0.9.19), for the record, in their data download and nowhere public.
// Restores the instance's own About page when done.
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, joinByInvite, connect, emit, setRank, fixtureInvite, deleteInvite, sleep, PASSWORD, T, BASE, ORIGIN, REPO, checkAnswer } from './helpers.mjs'

const { unzipSync, strFromU8 } = createRequire(`${REPO}/apps/server/package.json`)('fflate')

const P = 'it-about'
await cleanupLeftovers(P)
const users = []
const sockets = []
const [saved] = await query(`select about, about_version, about_updated_at, about_news_at, about_news_by, about_change_note, about_revision, public_servers from instance_settings where id = 1`)
// The record's rows this suite's saves add (1.0.0), taken away when done
const [{ max: firstRow }] = await query(`select coalesce(max(id), 0)::int max from instance_document_revisions`)
let role = null

const send = (socket, channelId, content) => emit(socket, 'message:send', { channelId, content, nonce: crypto.randomUUID() })
// The public info's version, news and whether it's written (updatedAt, 0.9.19, checked on its own)
const info = async () => (({ written, version, newsAt }) => ({ written, version, newsAt }))((await http(null, 'GET', '/api/instance')).json.instance.about)
const accepted = async (u) => (await query(`select about_accepted_version v from "user" where id = $1`, [u.id]))[0].v
// When they accepted (0.9.19), and whether that's within a minute of now
const acceptedAt = async (u) => (await query(`select about_accepted_at t from "user" where id = $1`, [u.id]))[0].t
const justNow = (t) => t instanceof Date && Math.abs(Date.now() - t.getTime()) < 60_000

try {
  // Empty to start with, whatever this instance has written.
  await query(`update instance_settings set about = '', about_version = 0, about_news_at = null, about_news_by = null, about_change_note = null where id = 1`)

  const A = await signUp(P, 'admin', 'Ada Admin'), U = await signUp(P, 'user', 'Uma User', { host: false }), E = await signUp(P, 'editor', 'Eli Editor', { host: false })
  users.push(A, U, E)
  await setRank(A.id, 'admin')

  // ------------------------------------------------------------ before it's written
  check('nothing written: public info says so', { written: false, version: 0, newsAt: null }, await info())
  check('anyone can read it, signed out too', [200, ''], await http(null, 'GET', '/api/instance/about').then((r) => [r.status, r.json.about.body]))
  check('new accounts count as having accepted the empty page', 0, await accepted(U))
  check('…with no time: nobody accepted anything (0.9.19)', null, await acceptedAt(U))
  check('the seeded Admin role holds Edit the front page', 65536, (await query(`select permissions & 65536 p from instance_roles where builtin = 'admin'`))[0].p)

  // ------------------------------------------------------------ writing it
  const body = '## Rules\n\n1. **Be kind.**\n2. Use an email address you check.'
  // bit: instance EDIT_ABOUT refused
  check('a User cannot write it', 403, (await http(U.cookie, 'PUT', '/api/instance/about', { body })).status)
  check('signed out cannot write it', 401, (await http(null, 'PUT', '/api/instance/about', { body })).status)
  const first = await http(A.cookie, 'PUT', '/api/instance/about', { body })
  check('an Admin writes it', [200, body, 0, null], [first.status, first.json.about.body, first.json.about.version, first.json.about.newsAt])
  check('now it is written', { written: true, version: 0, newsAt: null }, await info())
  check('…and public info has when it was saved (0.9.19)', first.json.about.updatedAt, (await http(null, 'GET', '/api/instance')).json.instance.about.updatedAt)
  check('in the audit log', [{ letEveryoneKnow: false, acceptAgain: false }],
    (await query(`select details from audit_log where actor_id = $1 and action = 'about.update'`, [A.id])).map((r) => ({ letEveryoneKnow: r.details.letEveryoneKnow, acceptAgain: r.details.acceptAgain })))
  check('too long', 400, (await http(A.cookie, 'PUT', '/api/instance/about', { body: 'x'.repeat(20_001) })).status)
  check('accepting again needs something written', 400, (await http(A.cookie, 'PUT', '/api/instance/about', { body: '  ', acceptAgain: true })).status)

  // A custom instance role with just this permission.
  ;[role] = await query(`insert into instance_roles (name, permissions, position) values ($1, 65536, 5) returning id`, [`${P} editors ${T}`])
  await query(`update "user" set instance_role_id = $1 where id = $2`, [role.id, E.id])
  // bit: instance EDIT_ABOUT granted
  check('a custom role with Edit the front page writes it', 200, (await http(E.cookie, 'PUT', '/api/instance/about', { body: body + '\n3. Edited.' })).status)

  // ------------------------------------------------------------ signing up once it's written
  const invite = await fixtureInvite()
  const email = `${P}-late-${T}@test.local`
  const refused = await http(null, 'POST', '/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Lee Late', inviteCode: invite.code }, await checkAnswer('sign-up'))
  check('sign-up without accepting is refused', [403, true], [refused.status, /Accept the rules and terms on .*’s front page/.test(refused.json?.message ?? '')])
  check('…and the invite is still unused', 0, (await query(`select use_count from invites where id = $1`, [invite.id]))[0].use_count)
  const late = await http(null, 'POST', '/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Lee Late', inviteCode: invite.code, acceptAbout: true }, await checkAnswer('sign-up'))
  await deleteInvite(invite.id)
  check('sign-up accepting it works', 200, late.status)
  const L = { id: late.json.user.id, email, cookie: late.setCookie.map((c) => c.split(';')[0]).join('; ') }
  users.push(L)
  check('…and records the version accepted', 0, await accepted(L))
  check('…and when, close to now (0.9.19)', true, justNow(await acceptedAt(L)))
  const session = (await http(L.cookie, 'GET', '/api/auth/get-session?disableCookieCache=true')).json
  check('…kept out of the session', [true, false], [!!session?.user, 'aboutAcceptedAt' in (session?.user ?? {})])

  // ------------------------------------------------------------ a server to post in
  const created = (await http(A.cookie, 'POST', '/api/servers', { name: 'About Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  await joinByInvite(A, serverId, U)
  const sA = await connect(A), sU = await connect(U)
  sockets.push(sA, sU)
  const before = await send(sU, general, 'posted before the change')
  check('posting works before any change', true, before.success)
  const dm = (await http(U.cookie, 'POST', '/api/dms', { userId: A.id })).json
  const dmId = dm.channelId ?? dm.dm?.channelId ?? dm.channel?.id
  const dmMsg = await send(sU, dmId, 'a DM before the change')

  // ------------------------------------------------------------ letting everyone know
  const news = await http(A.cookie, 'PUT', '/api/instance/about', { body, letEveryoneKnow: true, changeNote: 'Calls work from phones now.' })
  check('letting everyone know: news, no new version', [200, 0, true, 'Calls work from phones now.', 'Ada Admin'],
    [news.status, news.json.about.version, !!news.json.about.newsAt, news.json.about.changeNote, news.json.about.newsBy])
  check('…and people can still post', true, (await send(sU, general, 'still fine')).success)
  const quiet = await http(A.cookie, 'PUT', '/api/instance/about', { body: body + ' ' })
  check('a small fix keeps the last news', 'Calls work from phones now.', quiet.json.about.changeNote)
  check('…and moves the date public info gives, with no news (0.9.19)', [quiet.json.about.updatedAt, news.json.about.newsAt, true],
    (({ updatedAt, newsAt }) => [updatedAt, newsAt, updatedAt > newsAt])((await http(null, 'GET', '/api/instance')).json.instance.about))

  // ------------------------------------------------------------ a change that matters
  const again = await http(A.cookie, 'PUT', '/api/instance/about', { body, acceptAgain: true, changeNote: 'Rule 2 is new.' })
  check('asking everyone to accept again raises the version', [200, 1, 'Rule 2 is new.'], [again.status, again.json.about.version, again.json.about.changeNote])
  check('public info has the new version', 1, (await http(null, 'GET', '/api/instance')).json.instance.about.version)
  check('the editor has accepted what they saved', 1, await accepted(A))
  check('…and when (0.9.19)', true, justNow(await acceptedAt(A)))
  check('the editor can still post', true, (await send(sA, general, 'from the editor')).success)

  const refusedSend = await send(sU, general, 'after the change')
  check('others cannot post until they accept', [false, 'ABOUT_NOT_ACCEPTED'], [refusedSend.success, refusedSend.code])
  check('…not in DMs either', 'ABOUT_NOT_ACCEPTED', (await send(sU, dmId, 'a DM after')).code)
  check('…nor react', 403, (await http(U.cookie, 'PUT', `/api/messages/${before.messageId}/reactions/${encodeURIComponent('👍')}`)).status)
  check('…but taking a reaction away still works', 204, (await http(U.cookie, 'DELETE', `/api/messages/${before.messageId}/reactions/${encodeURIComponent('👍')}`)).status)
  check('…nor edit', 403, (await http(U.cookie, 'PATCH', `/api/servers/${serverId}/channels/${general}/messages/${before.messageId}`, { content: 'edited' })).status)
  check('…nor edit a DM', 403, (await http(U.cookie, 'PATCH', `/api/dms/${dmId}/messages/${dmMsg.messageId}`, { content: 'edited' })).status)
  const attach = await fetch(`${BASE}/api/attachments?channelId=${general}`, { method: 'POST', headers: { Cookie: U.cookie, Origin: ORIGIN } })
  check('…nor attach files', [403, 'ABOUT_NOT_ACCEPTED'], [attach.status, (await attach.json()).code])
  check('reading still works', 200, (await http(U.cookie, 'GET', `/api/servers/${serverId}/channels/${general}/messages`)).status)

  // ------------------------------------------------------------ accepting
  check('accepting an old version is refused', 409, (await http(U.cookie, 'POST', '/api/instance/about/accept', { version: 0 })).status)
  check('signed out cannot accept', 401, (await http(null, 'POST', '/api/instance/about/accept', { version: 1 })).status)
  const yes = await http(U.cookie, 'POST', '/api/instance/about/accept', { version: 1 })
  check('accepting the current version', [200, 1, true], [yes.status, yes.json.aboutAcceptedVersion, !!yes.json.aboutSeenAt])
  const whenU = await acceptedAt(U)
  check('…records when, close to now (0.9.19), and only the version and the reading go back', [true, ['aboutAcceptedVersion', 'aboutSeenAt']],
    [justNow(whenU), Object.keys(yes.json).sort()])
  check('then posting works again', true, (await send(sU, general, 'accepted')).success)
  await sleep(1100)
  check('accepting the same version again keeps when they first accepted it (0.9.19)', [200, whenU.getTime()],
    [(await http(U.cookie, 'POST', '/api/instance/about/accept', { version: 1 })).status, (await acceptedAt(U)).getTime()])

  // ------------------------------------------------------------ reading it
  await query(`update "user" set about_seen_at = null where id = $1`, [U.id])
  const seen = await http(U.cookie, 'POST', '/api/instance/about/seen')
  check('opening it is remembered', [200, true], [seen.status, !!(await query(`select about_seen_at from "user" where id = $1`, [U.id]))[0].about_seen_at])
  check('…and leaves when they accepted alone (0.9.19)', [1, whenU.getTime(), ['aboutAcceptedVersion', 'aboutSeenAt']], [await accepted(U), (await acceptedAt(U)).getTime(), Object.keys(seen.json).sort()])

  // ------------------------------------------------------------ for the record (0.9.19)
  // A bot is given the version without anyone accepting it: no time (it goes with its owner's account)
  const bot = (await http(A.cookie, 'POST', '/api/bots', { name: 'Rules Bot' })).json?.bot
  check('a bot holds the version, with no time', [1, null], bot ? [await accepted(bot), await acceptedAt(bot)] : ['no bot'])
  // Their data download says which version they accepted, and when
  check('asking for your data', 202, (await http(U.cookie, 'POST', '/api/users/me/export')).status)
  let made = 'making'
  for (let i = 0; i < 60 && made === 'making'; i++) { await sleep(500); made = (await http(U.cookie, 'GET', '/api/users/me/export')).json.export.status }
  const zip = await fetch(`${BASE}/api/users/me/export/download`, { headers: { Cookie: U.cookie, Origin: ORIGIN } })
  const profile = made === 'ready' ? JSON.parse(strFromU8(unzipSync(new Uint8Array(await zip.arrayBuffer()))['profile.json'])) : {}
  check('your data: the version you accepted and when', ['ready', 1, whenU.toISOString()], [made, profile.aboutAcceptedVersion, profile.aboutAcceptedAt])

  // ------------------------------------------------------------ emptying it
  const whenA = await acceptedAt(A)
  await http(A.cookie, 'PUT', '/api/instance/about', { body: '' })
  check('the editor saving it empty accepts nothing: their time stays (0.9.19)', whenA.getTime(), (await acceptedAt(A)).getTime())
  await query(`update "user" set about_accepted_version = null where id = $1`, [U.id])
  check('with nothing written, nobody is held back', true, (await send(sU, general, 'nothing to accept')).success)
  check('accepting while nothing is written leaves their time as it was (0.9.19)', [200, whenU.getTime()], [(await http(U.cookie, 'POST', '/api/instance/about/accept', { version: 1 })).status, (await acceptedAt(U)).getTime()])
  {
    const inv = await fixtureInvite()
    const em = `${P}-empty-${T}@test.local`
    const r = await http(null, 'POST', '/api/auth/sign-up/email', { email: em, password: PASSWORD, name: 'Em Empty', inviteCode: inv.code, acceptAbout: true }, await checkAnswer('sign-up'))
    await deleteInvite(inv.id)
    if (r.json?.user?.id) users.push({ id: r.json.user.id, email: em })
    check('signing up with the box ticked while nothing is written records no time (0.9.19)', [200, null], [r.status, r.json?.user?.id ? await acceptedAt({ id: r.json.user.id }) : 'no user'])
  }

  // ------------------------------------------------------------ public servers it names (0.9.19)
  // Counted as each person would find them listed: whatever this instance has public already, plus one of ours
  await query(`update instance_settings set public_servers = true where id = 1`)
  const listed = async (cookie) => (await http(cookie, 'GET', '/api/public-servers')).json.servers.length
  const counted = async (cookie) => (await http(cookie, 'GET', '/api/instance/about')).json.about.publicServers
  const [outBefore, inBefore] = [await listed(null), await listed(U.cookie)]
  check('the page counts the public servers, as the list has them', [outBefore, inBefore], [await counted(null), await counted(U.cookie)])
  await query(`update servers set public = true, public_since = now(), age_restricted = true where id = $1`, [serverId])
  check('an age-restricted one counts signed in, not signed out', [outBefore, inBefore + 1, outBefore, inBefore + 1],
    [await counted(null), await counted(U.cookie), await listed(null), await listed(U.cookie)])
  await query(`update servers set age_restricted = false where id = $1`, [serverId])
  check('…and once it isn’t, signed out too', [outBefore + 1, inBefore + 1], [await counted(null), await counted(U.cookie)])
  check('what PUT returns leaves the count out', false, 'publicServers' in (await http(A.cookie, 'PUT', '/api/instance/about', { body })).json.about)
  await query(`update instance_settings set public_servers = false where id = 1`)
  check('none while the instance has public servers off', [0, 0], [await counted(null), await counted(U.cookie)])
  await query(`update servers set public = false, public_since = null where id = $1`, [serverId])
  // Open tabs hear when a server goes public or private, so the count they show is asked again
  await query(`update instance_settings set public_servers = true where id = 1`)
  const heard = () => new Promise((resolve) => { const t = setTimeout(() => resolve(false), 3000); sU.once('instance:updated', () => { clearTimeout(t); resolve(true) }) })
  let told = heard()
  check('the Master makes it public', 200, (await http(A.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'on' })).status)
  check('…open tabs are told (instance:updated), and the count has it', [true, outBefore + 1], [await told, await counted(null)])
  told = heard()
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'off' })
  check('…and told again when it stops being public', [true, outBefore], [await told, await counted(null)])

  await http(A.cookie, 'DELETE', `/api/servers/${serverId}`)
} finally {
  for (const s of sockets) s.disconnect()
  await query(`update instance_settings set about = $1, about_version = $2, about_updated_at = $3, about_news_at = $4, about_news_by = $5, about_change_note = $6, public_servers = $7, about_revision = $8 where id = 1`,
    [saved.about, saved.about_version, saved.about_updated_at, saved.about_news_at, saved.about_news_by, saved.about_change_note, saved.public_servers, saved.about_revision])
  for (const u of users) await deleteAccount(u)
  if (role) await query(`delete from instance_roles where id = $1`, [role.id])
  await query(`update "user" set about_accepted_revision = null where about_accepted_revision > $1`, [firstRow])
  await query(`delete from instance_document_revisions where id > $1`, [firstRow])
}
await finish()
