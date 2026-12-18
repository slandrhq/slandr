// 0.7.3, server onboarding: the welcome, rules, roles people pick and
// channels to start in; who sets it up; new members accepting the rules
// before posting (and again after a change that matters); picking roles,
// never powerful ones.
import crypto from 'node:crypto'
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, joinByInvite, connect, emit, sleep, BASE, ORIGIN } from './helpers.mjs'

const P = 'it-onb'
await cleanupLeftovers(P)
const users = []
const sockets = []
const send = (socket, channelId, content) => emit(socket, 'message:send', { channelId, content, nonce: crypto.randomUUID() })

try {
  const O = await signUp(P, 'owner', 'Olive Owner'), M = await signUp(P, 'mod', 'Max Mod'), A = await signUp(P, 'old', 'Ada Already'),
    N = await signUp(P, 'new', 'Nia New'), L = await signUp(P, 'late', 'Lee Late')
  users.push(O, M, A, N, L)
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Onboard Server' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  const base = `/api/servers/${serverId}`
  const help = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'help', type: 'text' })).json.channel.id
  const voice = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'lounge', type: 'voice' })).json.channel.id
  await joinByInvite(O, serverId, M, A)
  const modRole = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Moderator', permissions: 8 | 8192 })).json.role // Manage messages, Kick
  await http(O.cookie, 'PUT', `${base}/roles/${modRole.id}/members/${M.id}`)
  const wood = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Woodworkers', color: '#8a4b2d' })).json.role
  const metal = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Metalworkers' })).json.role

  // ------------------------------------------------------------ before it's set up
  const empty = await http(A.cookie, 'GET', `${base}/onboarding`)
  check('off to start with', [200, false, false], [empty.status, empty.json.onboarding.enabled, empty.json.me.mustAccept])
  check('non-members can’t read it', 404, (await http(N.cookie, 'GET', `${base}/onboarding`)).status)

  // ------------------------------------------------------------ pickable roles
  check('a role that moderates can’t be pickable', 400, (await http(O.cookie, 'PATCH', `${base}/roles/${modRole.id}`, { pickable: true })).status)
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const everyone = roles.find((r) => r.isEveryone)
  check('nor @everyone', 400, (await http(O.cookie, 'PATCH', `${base}/roles/${everyone.id}`, { pickable: true })).status)
  check('a plain role can', [200, true], await http(O.cookie, 'PATCH', `${base}/roles/${wood.id}`, { pickable: true }).then((r) => [r.status, r.json.role.pickable]))
  await http(O.cookie, 'PATCH', `${base}/roles/${metal.id}`, { pickable: true })
  check('the roles list says which are pickable', ['Metalworkers', 'Woodworkers'], (await http(O.cookie, 'GET', `${base}/roles`)).json.roles.filter((r) => r.pickable).map((r) => r.name).sort())
  check('giving a pickable role power unmarks it', false, (await http(O.cookie, 'PATCH', `${base}/roles/${metal.id}`, { permissions: 8 })).json.role.pickable)
  await http(O.cookie, 'PATCH', `${base}/roles/${metal.id}`, { permissions: 0, pickable: true })

  // ------------------------------------------------------------ setting it up
  const rules = '1. **Be kind.**\n2. Credit other people’s work.'
  const setup = { enabled: true, welcome: 'Welcome to **Onboard Server**.', rules, rulesRequired: true, question: 'What do you work with?', startChannelIds: [help, general] }
  check('a member can’t set it up', 403, (await http(A.cookie, 'PUT', `${base}/onboarding`, setup)).status)
  check('a moderator without Manage server can’t either', 403, (await http(M.cookie, 'PUT', `${base}/onboarding`, setup)).status)
  check('channels to start in must be text channels here', 400, (await http(O.cookie, 'PUT', `${base}/onboarding`, { ...setup, startChannelIds: [voice] })).status)
  check('up to 5 of them', 400, (await http(O.cookie, 'PUT', `${base}/onboarding`, { ...setup, startChannelIds: Array.from({ length: 6 }, () => crypto.randomUUID()) })).status)
  const saved = await http(O.cookie, 'PUT', `${base}/onboarding`, setup)
  check('the Master sets it up', [200, true, true, 'What do you work with?', ['help', 'chat'], ['Woodworkers', 'Metalworkers']],
    [saved.status, saved.json.onboarding.enabled, saved.json.onboarding.rulesRequired, saved.json.onboarding.question, saved.json.onboarding.channels.map((c) => c.name), saved.json.onboarding.roles.map((r) => r.name)])
  check('in the audit log', true, (await query(`select details from audit_log where action = 'server.onboarding' and actor_id = $1`, [O.id]))[0]?.details.changed.includes('rules'))

  // ------------------------------------------------------------ members from before
  const before = (await http(A.cookie, 'GET', `${base}/onboarding`)).json.me
  check('members from before: no steps, nothing to accept', [true, false], [!!before.onboardedAt, before.mustAccept])
  const sA = await connect(A), sM = await connect(M)
  sockets.push(sA, sM)
  check('…and they post as before', true, (await send(sA, general, 'hello from before')).success)

  // ------------------------------------------------------------ a new member
  await joinByInvite(O, serverId, N)
  const fresh = (await http(N.cookie, 'GET', `${base}/onboarding`)).json.me
  check('a new member gets the steps and must accept', [null, true], [fresh.onboardedAt, fresh.mustAccept])
  check('their standing says so too', [true, false], await http(N.cookie, 'GET', `${base}/me/limits`).then((r) => [r.json.mustAcceptRules, r.json.acceptedRulesBefore]))
  const sN = await connect(N)
  sockets.push(sN)
  const refused = await send(sN, general, 'hi!')
  check('they can’t post before accepting', [false, 'RULES_NOT_ACCEPTED'], [refused.success, refused.code])
  check('…nor react', 403, (await http(N.cookie, 'PUT', `/api/messages/${(await send(sA, general, 'react to me')).messageId}/reactions/${encodeURIComponent('👍')}`)).status)
  const attach = await fetch(`${BASE}/api/attachments?channelId=${general}`, { method: 'POST', headers: { Cookie: N.cookie, Origin: ORIGIN } })
  check('…nor attach files', [403, 'RULES_NOT_ACCEPTED'], [attach.status, (await attach.json()).code])
  check('…but can read', 200, (await http(N.cookie, 'GET', `${base}/channels/${general}/messages`)).status)
  const dm = (await http(N.cookie, 'POST', '/api/dms', { userId: A.id })).json
  check('…and DMs aren’t affected', true, (await send(sN, dm.channelId ?? dm.dm?.channelId ?? dm.channel?.id, 'a DM')).success)
  check('a moderator from before posts, like any member from before', true, (await send(sM, general, 'from the moderator')).success)

  // Picking roles.
  check('picking a role that isn’t pickable is refused', 400, (await http(N.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: [modRole.id] })).status)
  const picked = await http(N.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: [wood.id, metal.id] })
  check('picking roles', [200, [metal.id, wood.id].sort()], [picked.status, picked.json.me.pickedRoleIds.sort()])
  check('dropping one keeps the other', [wood.id], (await http(N.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: [wood.id] })).json.me.pickedRoleIds)
  check('picks are in the audit log', ['role.drop', 'role.pick', 'role.pick'], (await query(`select action from audit_log where actor_id = $1 and action like 'role.%' order by action`, [N.id])).map((r) => r.action))
  // A role that gains power after being marked unpickable isn't handed out.
  await http(O.cookie, 'PATCH', `${base}/roles/${metal.id}`, { permissions: 8 })
  check('a role that became powerful can’t be picked any more', 400, (await http(N.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: [wood.id, metal.id] })).status)

  // Manage nicknames and Manage emoji aren't picked either (0.10.0 F9, canBePicked): picked, they renamed
  // everyone below the role and removed the server's emoji, GIFs and sounds
  const namers = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Namers', permissions: 2 ** 25 })).json.role
  const emojiKeepers = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Emoji keepers', permissions: 2 ** 23 })).json.role
  const marked = await Promise.all([namers, emojiKeepers].map((r) => http(O.cookie, 'PATCH', `${base}/roles/${r.id}`, { pickable: true })))
  check('a role with Manage nicknames, and one with Manage emoji, can’t be marked pickable', [[400, 'A role with moderation or management permissions can’t be picked.'], [400, 'A role with moderation or management permissions can’t be picked.']],
    marked.map((r) => [r.status, r.json?.message]))
  const ten = []
  for (let i = 0; i < 10; i++) { const u = await signUp(P, `pick${i}`, `Picker ${i}`); users.push(u); ten.push(u) }
  await joinByInvite(O, serverId, ...ten)
  const pickedPower = await Promise.all(ten.map((u) => http(u.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: [namers.id, emojiKeepers.id] })))
  check('…so 10 members picking both at once are refused, and nobody holds either', [Array(10).fill(400), 0],
    [pickedPower.map((r) => r.status), (await query(`select count(*)::int as n from member_roles where role_id = any($1)`, [[namers.id, emojiKeepers.id]]))[0].n])
  check('…nor renames a member below the role, nor reaches the emoji', [403, 403],
    [(await http(ten[0].cookie, 'PUT', `${base}/profiles/${A.id}`, { nickname: 'Renamed' })).status, (await http(ten[0].cookie, 'PATCH', `${base}/emoji/${crypto.randomUUID()}`, { name: 'gone' })).status])
  // Honest use: a role that gives only ordinary things is picked by the ten at once
  const plain = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Regulars', permissions: String((1n << 0n) | (1n << 1n) | (1n << 24n) | (1n << 27n)) })).json.role
  check('a role with View channel, Send messages, Change nickname and Add reactions is pickable', 200, (await http(O.cookie, 'PATCH', `${base}/roles/${plain.id}`, { pickable: true })).status)
  const pickedPlain = await Promise.all(ten.map((u) => http(u.cookie, 'PUT', `${base}/onboarding/roles`, { roleIds: [plain.id] })))
  check('…and the ten pick it at once', [Array(10).fill(200), 10], [pickedPlain.map((r) => r.status), (await query(`select count(*)::int as n from member_roles where role_id = $1`, [plain.id]))[0].n])

  // Accepting.
  check('accepting an old version is refused', 409, (await http(N.cookie, 'POST', `${base}/onboarding/accept`, { version: 5 })).status)
  check('accepting', [200, false, 0], await http(N.cookie, 'POST', `${base}/onboarding/accept`, { version: 0 }).then((r) => [r.status, r.json.me.mustAccept, r.json.me.rulesAcceptedVersion]))
  check('then they post', true, (await send(sN, general, 'hello, accepted')).success)
  check('finishing the steps', true, !!(await http(N.cookie, 'POST', `${base}/onboarding/done`)).json.me.onboardedAt)

  // ------------------------------------------------------------ a change that matters
  check('asking again needs rules required', 400, (await http(O.cookie, 'PUT', `${base}/onboarding`, { rulesRequired: false, acceptAgain: true })).status)
  const again = await http(O.cookie, 'PUT', `${base}/onboarding`, { rules: rules + '\n3. Safety first.', acceptAgain: true, changeNote: 'Rule 3 is new.' })
  check('asking everyone to accept again', [200, 1, 'Rule 3 is new.', true], [again.status, again.json.onboarding.rulesVersion, again.json.onboarding.rulesChangeNote, !!again.json.onboarding.rulesNewsAt])
  check('the Master has accepted what they saved', false, again.json.me.mustAccept)
  check('members from before are asked now too', true, (await http(A.cookie, 'GET', `${base}/onboarding`)).json.me.mustAccept)
  check('…and say they’d accepted before', true, (await http(A.cookie, 'GET', `${base}/me/limits`)).json.acceptedRulesBefore)
  check('…and can’t post until they do', 'RULES_NOT_ACCEPTED', (await send(sA, general, 'after the change')).code)
  await http(A.cookie, 'POST', `${base}/onboarding/accept`, { version: 1 })
  check('…then they can', true, (await send(sA, general, 'accepted the change')).success)
  // Moderators accept the rules like anyone (they were never asked, until 0.9.8).
  check('a moderator is asked too, and can’t post until they accept', [true, true, 'RULES_NOT_ACCEPTED'],
    [(await http(M.cookie, 'GET', `${base}/onboarding`)).json.me.mustAccept, (await http(M.cookie, 'GET', `${base}/me/limits`)).json.mustAcceptRules, (await send(sM, general, 'as a moderator')).code])
  await http(M.cookie, 'POST', `${base}/onboarding/accept`, { version: 1 })
  check('…then they can', true, (await send(sM, general, 'the moderator accepted')).success)
  // The Master too, when the rules they'd accepted aren't the ones in force (someone else with Manage server changed them and asked everyone again).
  await query(`update server_members set rules_accepted_version = 0 where user_id = $1 and server_id = $2`, [O.id, serverId])
  const sO = await connect(O)
  sockets.push(sO)
  check('the Master is asked as well', [true, 'RULES_NOT_ACCEPTED'], [(await http(O.cookie, 'GET', `${base}/me/limits`)).json.mustAcceptRules, (await send(sO, general, 'as the Master')).code])
  await http(O.cookie, 'POST', `${base}/onboarding/accept`, { version: 1 })
  check('…and posts once they have', true, (await send(sO, general, 'the Master accepted')).success)

  // Letting everyone know without asking.
  await query(`update server_members set rules_seen_at = null where user_id = $1 and server_id = $2`, [L.id, serverId]) // not a member yet; harmless
  const news = await http(O.cookie, 'PUT', `${base}/onboarding`, { welcome: 'Welcome back.', letEveryoneKnow: true, changeNote: 'New welcome.' })
  check('letting everyone know: news, same version', [1, 'New welcome.'], [news.json.onboarding.rulesVersion, news.json.onboarding.rulesChangeNote])
  check('reading Welcome and rules is remembered', true, !!(await http(A.cookie, 'POST', `${base}/onboarding/seen`)).json.me.rulesSeenAt)

  // ------------------------------------------------------------ turning things off
  await http(O.cookie, 'PUT', `${base}/onboarding`, { rulesRequired: false })
  await joinByInvite(O, serverId, L)
  const sL = await connect(L)
  sockets.push(sL)
  check('rules not required: a new member posts straight away', true, (await send(sL, general, 'no rules to accept')).success)
  check('turning it back on doesn’t ask those already here', false, (await http(O.cookie, 'PUT', `${base}/onboarding`, { rulesRequired: true }).then(() => http(L.cookie, 'GET', `${base}/onboarding`))).json.me.mustAccept)
  await http(O.cookie, 'PUT', `${base}/onboarding`, { enabled: false })
  await query(`update server_members set onboarded_at = null where user_id = $1 and server_id = $2`, [L.id, serverId])
  await http(O.cookie, 'PUT', `${base}/onboarding`, { enabled: true })
  check('turning onboarding on skips the steps for those already here', true, !!(await http(L.cookie, 'GET', `${base}/onboarding`)).json.me.onboardedAt)
  await sleep(100)

  await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) await deleteAccount(u)
}
await finish()
