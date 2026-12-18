// Invites: creation, public preview, accepting, limits, expiry, races,
// listing and revoking.
import { check, finish, http, query, signUp, deleteAccount, cleanupLeftovers, setRank, confirm } from './helpers.mjs'

const P = 'it-in'
await cleanupLeftovers(P)
const users = {}
for (const tag of ['a', 'b', 'c', 'd', 'e']) users[tag] = await signUp(P, tag)
const { a: A, b: B, c: C, d: D, e: E } = users

const created = await http(A.cookie, 'POST', '/api/servers', { name: 'Invite Test' })
const S = created.json.server.id, general = created.json.defaultChannelId
const random = (await http(A.cookie, 'POST', `/api/servers/${S}/channels`, { name: 'random' })).json.channel.id

// --- create + preview
const inv1 = await http(A.cookie, 'POST', `/api/servers/${S}/invites`, {})
check('owner creates invite', 201, inv1.status)
const code1 = inv1.json.invite.code
check('code format xxxxx-xxxxx', true, /^[a-z2-7]{5}-[a-z2-7]{5}$/.test(code1))

const pv = await http(B.cookie, 'GET', `/api/invites/${code1}`)
check('preview works', 200, pv.status)
check('preview shows server, count, inviter', { name: 'Invite Test', count: 1, inviter: A.name, alreadyMember: false },
  { name: pv.json.server.name, count: pv.json.server.memberCount, inviter: pv.json.inviter.name, alreadyMember: pv.json.alreadyMember })
check('preview reveals no ids or emails', false, JSON.stringify(pv.json).includes(S) || JSON.stringify(pv.json).includes('@test.local'))
check('preview needs no sign-in', 200, (await http(null, 'GET', `/api/invites/${code1}`)).status)
check('malformed code is 404', 404, (await http(null, 'GET', '/api/invites/not-a-code')).status)
check('unknown code is 404', 404, (await http(null, 'GET', '/api/invites/aaaaa-bbbbb')).status)

// --- accept
check('accepting needs sign-in', 401, (await http(null, 'POST', `/api/invites/${code1}/accept`)).status)
const acc = await http(B.cookie, 'POST', `/api/invites/${code1}/accept`)
check('member joins via invite', { status: 200, serverId: S, channelId: general, alreadyMember: false },
  { status: acc.status, serverId: acc.json.serverId, channelId: acc.json.channelId, alreadyMember: acc.json.alreadyMember })
check('server now in their list', true, (await http(B.cookie, 'GET', '/api/servers')).json.servers.some((s) => s.id === S))
check('they can read channels', 200, (await http(B.cookie, 'GET', `/api/servers/${S}/channels`)).status)
const again = await http(B.cookie, 'POST', `/api/invites/${code1}/accept`)
check('accepting again is a no-op', true, again.status === 200 && again.json.alreadyMember === true)
check('preview knows they are a member', true, (await http(B.cookie, 'GET', `/api/invites/${code1}`)).json.alreadyMember)

// --- members can invite too; landing channel; use limit
const inv2 = await http(B.cookie, 'POST', `/api/servers/${S}/invites`, { maxUses: 1, channelId: random, expiresInHours: 24 })
// bit: server CREATE_INVITE granted
check('member creates one-use invite into #random', 201, inv2.status)
const code2 = inv2.json.invite.code
check('lands in #random', random, (await http(C.cookie, 'POST', `/api/invites/${code2}/accept`)).json.channelId)
const d2 = await http(D.cookie, 'POST', `/api/invites/${code2}/accept`)
check('second use of one-use invite refused', { status: 410, error: 'This invite has been used up' }, { status: d2.status, error: d2.json.error })
check('preview of used-up invite is 410', 410, (await http(null, 'GET', `/api/invites/${code2}`)).status)

// --- validation
check('landing channel from another server rejected', 400,
  (await http(A.cookie, 'POST', `/api/servers/${S}/invites`, { channelId: '00000000-0000-4000-8000-000000000000' })).status)
check('odd expiry rejected', 400, (await http(A.cookie, 'POST', `/api/servers/${S}/invites`, { expiresInHours: 5 })).status)
check('non-member cannot create invite', 404, (await http(E.cookie, 'POST', `/api/servers/${S}/invites`, {})).status)

// --- expiry (backdated directly: the API can't create an already-expired invite)
const code3 = (await http(A.cookie, 'POST', `/api/servers/${S}/invites`, { expiresInHours: 1 })).json.invite.code
await query("update invites set expires_at = now() - interval '1 minute' where code = $1", [code3])
const exp = await http(null, 'GET', `/api/invites/${code3}`)
check('expired preview is 410', { status: 410, error: 'This invite has expired' }, { status: exp.status, error: exp.json.error })
check('expired invite cannot be accepted', 410, (await http(D.cookie, 'POST', `/api/invites/${code3}/accept`)).status)

// --- race: 8 people at once on a 2-use invite
const racers = []
for (let i = 0; i < 8; i++) racers.push(await signUp(P, `r${i}`))
const code4 = (await http(A.cookie, 'POST', `/api/servers/${S}/invites`, { maxUses: 2 })).json.invite.code
const results = await Promise.all(racers.map((r) => http(r.cookie, 'POST', `/api/invites/${code4}/accept`)))
check('race: exactly 2 of 8 get in', [2, 6], [results.filter((r) => r.status === 200).length, results.filter((r) => r.status === 410).length])
check('race: use count stops at 2', 2, (await query('select use_count from invites where code = $1', [code4]))[0].use_count)

// --- listing and revoking
check('member sees only their own invites', [code2], (await http(B.cookie, 'GET', `/api/servers/${S}/invites`)).json.invites.map((i) => i.code))
const aList = (await http(A.cookie, 'GET', `/api/servers/${S}/invites`)).json.invites
check('owner sees all invites', 4, aList.length)
const i2 = aList.find((i) => i.code === code2)
check('listing shows state', { usedUp: true, channel: 'random', creator: B.name }, { usedUp: i2.usedUp, channel: i2.channel?.name, creator: i2.creator.name })
const inv1Id = aList.find((i) => i.code === code1).id
// bit: server MANAGE_INVITES refused
check("member cannot revoke someone else's invite", 403, (await http(B.cookie, 'DELETE', `/api/servers/${S}/invites/${inv1Id}`)).status)
check('member revokes their own', 204, (await http(B.cookie, 'DELETE', `/api/servers/${S}/invites/${i2.id}`)).status)
// Manage invites, without owning the server (0.10.0, K2): a role holding it alone revokes the owner's
const inviteRole = (await http(A.cookie, 'POST', `/api/servers/${S}/roles`, { name: 'Invites', permissions: String(1 << 17) })).json.role
await http(A.cookie, 'PUT', `/api/servers/${S}/roles/${inviteRole.id}/members/${C.id}`)
// bit: server MANAGE_INVITES granted
check("with Manage invites, a member revokes someone else's", 204, (await http(C.cookie, 'DELETE', `/api/servers/${S}/invites/${aList.find((i) => i.code === code4).id}`)).status)
check('owner revokes any', 204, (await http(A.cookie, 'DELETE', `/api/servers/${S}/invites/${inv1Id}`)).status)
check('revoked invite is gone', 404, (await http(null, 'GET', `/api/invites/${code1}`)).status)
check('invalid invite id is 404', 404, (await http(A.cookie, 'DELETE', `/api/servers/${S}/invites/not-a-uuid`)).status)

// --- group invites (0.10.0 k4c, S122): ticked "for a group signing up together", so sign-ups through one from one address
// aren't held to its 10 an hour (sign-up-check measures the counts). An Admin's instance invite; a server's only while
// Access lets servers make them, by someone holding Manage server there (K4C-D1), never a bot or a demo account; always
// with max uses (K4C-D2)
const [settingBefore] = await query('select server_group_invites, server_invites_create_accounts from instance_settings where id = 1')
const bots = [], demos = []
try {
  await setRank(E.id, 'admin')
  const plain = await http(E.cookie, 'POST', '/api/instance/invites', { maxUses: 300 })
  check('an Admin’s instance invite, unticked: not a group invite', [201, false], [plain.status, plain.json?.invite?.forGroup])
  const noUses = await http(E.cookie, 'POST', '/api/instance/invites', { forGroup: true })
  check('…ticked with no number of uses: refused (400 GROUP_NEEDS_USES)', [400, 'GROUP_NEEDS_USES', 'A group invite needs a number of uses.'], [noUses.status, noUses.json?.code, noUses.json?.message])
  const lecture = await http(E.cookie, 'POST', '/api/instance/invites', { forGroup: true, maxUses: 300, expiresInHours: 24 })
  check('…ticked, 300 uses: a group invite', [201, true, 300], [lecture.status, lecture.json?.invite?.forGroup, lecture.json?.invite?.maxUses])
  const instList = (await http(E.cookie, 'GET', '/api/instance/invites')).json.invites
  check('…the instance’s list says which is for a group', [true, false], [instList.find((i) => i.code === lecture.json.invite.code)?.forGroup, instList.find((i) => i.code === plain.json.invite.code)?.forGroup])
  const made = await query(`select details from audit_log where action = 'invite.create' and actor_id = $1`, [E.id])
  check('…and the audit log says so', [true, true], [made.some((a) => a.details?.code === lecture.json.invite.code && a.details?.forGroup === true), made.some((a) => a.details?.code === plain.json.invite.code && a.details?.forGroup === false)])
  for (const i of [plain, lecture]) await http(E.cookie, 'DELETE', `/api/instance/invites/${i.json.invite.id}`)

  // Access's switch, off by default
  await query('update instance_settings set server_group_invites = false where id = 1')
  check('the instance says servers can’t make group invites (the default)', false, (await http(null, 'GET', '/api/instance')).json.instance.serverGroupInvites)
  check('…someone without Manage access can’t change that (403)', 403, (await http(A.cookie, 'PATCH', '/api/instance', { serverGroupInvites: true })).status)
  const off = await http(A.cookie, 'POST', `/api/servers/${S}/invites`, { forGroup: true, maxUses: 100 })
  check('while it’s off, even the owner can’t tick a server invite (403 GROUP_INVITES_OFF)', [403, 'GROUP_INVITES_OFF'], [off.status, off.json?.code])
  check('…nor a member', [403, 'GROUP_INVITES_OFF'], await http(B.cookie, 'POST', `/api/servers/${S}/invites`, { forGroup: true, maxUses: 100 }).then((r) => [r.status, r.json?.code]))
  const on = await http(E.cookie, 'PATCH', '/api/instance', { serverGroupInvites: true })
  check('an Admin lets servers make them', [200, true], [on.status, on.json?.instance?.serverGroupInvites])
  check('…in the audit log', true, (await query(`select details from audit_log where action = 'instance.settings' and actor_id = $1`, [E.id])).some((a) => a.details?.serverGroupInvites === true))
  // Fix round 2, S1: Access hides the switch while server invites make no accounts, so it's off then, though still stored on
  await query('update instance_settings set server_invites_create_accounts = false where id = 1')
  check('…but while server invites make no accounts (the switch hidden, still on), the owner can’t tick one (403 GROUP_INVITES_OFF)', [403, 'GROUP_INVITES_OFF'],
    await http(A.cookie, 'POST', `/api/servers/${S}/invites`, { forGroup: true, maxUses: 100 }).then((r) => [r.status, r.json?.code]))
  await query('update instance_settings set server_invites_create_accounts = true where id = 1')
  // bit: server MANAGE_SERVER refused
  const member = await http(B.cookie, 'POST', `/api/servers/${S}/invites`, { forGroup: true, maxUses: 100 })
  check('a member with Create invites only can’t tick one (403)', [403, 'GROUP_INVITE_MANAGE_SERVER'], [member.status, member.json?.code])
  check('…nor with Manage invites', 403, (await http(C.cookie, 'POST', `/api/servers/${S}/invites`, { forGroup: true, maxUses: 100 })).status)
  check('…and the same member’s unticked invite is made as before', [201, false], await http(B.cookie, 'POST', `/api/servers/${S}/invites`, { maxUses: 100 }).then((r) => [r.status, r.json?.invite?.forGroup]))
  check('the owner, with no number of uses: 400 GROUP_NEEDS_USES', [400, 'GROUP_NEEDS_USES'], await http(A.cookie, 'POST', `/api/servers/${S}/invites`, { forGroup: true }).then((r) => [r.status, r.json?.code]))
  const ownerGroup = await http(A.cookie, 'POST', `/api/servers/${S}/invites`, { forGroup: true, maxUses: 100 })
  check('the owner ticks one, 100 uses', [201, true], [ownerGroup.status, ownerGroup.json?.invite?.forGroup])
  const managers = (await http(A.cookie, 'POST', `/api/servers/${S}/roles`, { name: 'Managers', permissions: String(1 << 12) })).json.role
  await http(D.cookie, 'POST', `/api/invites/${(await http(A.cookie, 'POST', `/api/servers/${S}/invites`, { maxUses: 1 })).json.invite.code}/accept`)
  await http(A.cookie, 'PUT', `/api/servers/${S}/roles/${managers.id}/members/${D.id}`)
  // bit: server MANAGE_SERVER granted
  check('a member whose role holds Manage server ticks one', [201, true], await http(D.cookie, 'POST', `/api/servers/${S}/invites`, { forGroup: true, maxUses: 25 }).then((r) => [r.status, r.json?.invite?.forGroup]))
  // A bot holding Manage server (added by the owner, given the role)
  const madeBot = await http(A.cookie, 'POST', '/api/bots', { name: 'Group Bot' })
  if (madeBot.json?.bot?.id) bots.push(madeBot.json.bot.id)
  await http(A.cookie, 'POST', `/api/servers/${S}/bots`, { botId: madeBot.json?.bot?.id })
  await http(A.cookie, 'PUT', `/api/servers/${S}/roles/${managers.id}/members/${madeBot.json?.bot?.id}`)
  const asBot = (body) => http(null, 'POST', `/api/servers/${S}/invites`, body, { Authorization: `Bearer ${madeBot.json?.token}` })
  check('a bot holding Manage server makes an unticked invite', 201, (await asBot({ maxUses: 5 })).status)
  check('…but can’t tick one (403 GROUP_INVITE_BOT)', [403, 'GROUP_INVITE_BOT'], await asBot({ forGroup: true, maxUses: 100 }).then((r) => [r.status, r.json?.code]))
  const listed = (await http(A.cookie, 'GET', `/api/servers/${S}/invites`)).json.invites
  check('the server’s list says which are for a group', [true, 4], [listed.find((i) => i.code === ownerGroup.json.invite.code)?.forGroup, listed.filter((i) => i.forGroup === false).length])
  check('no invite ticked by a refused request was made', 2, Number((await query('select count(*) from invites where server_id = $1 and for_group', [S]))[0].count))
  // A demo account holding Manage server (fix round 1, N6: an Admin-driven puppet with a token) can't tick one either
  await confirm(E)
  const madeDemo = await http(E.cookie, 'POST', '/api/instance/demo-accounts', { name: 'Group Demo' })
  if (madeDemo.json?.user?.id) demos.push(madeDemo.json.user.id)
  const asDemo = (method, url, body) => http(null, method, url, body, { Authorization: `Bearer ${madeDemo.json?.token}` })
  await asDemo('POST', `/api/invites/${(await http(A.cookie, 'POST', `/api/servers/${S}/invites`, { maxUses: 1 })).json.invite.code}/accept`)
  await http(A.cookie, 'PUT', `/api/servers/${S}/roles/${managers.id}/members/${madeDemo.json?.user?.id}`)
  check('a demo account holding Manage server makes an unticked invite', [201, false], await asDemo('POST', `/api/servers/${S}/invites`, { maxUses: 5 }).then((r) => [r.status, r.json?.invite?.forGroup]))
  check('…but can’t tick one (403 GROUP_INVITE_DEMO)', [403, 'GROUP_INVITE_DEMO', 'A demo account can’t make a group invite.'], await asDemo('POST', `/api/servers/${S}/invites`, { forGroup: true, maxUses: 100 }).then((r) => [r.status, r.json?.code, r.json?.message]))
  check('…so still no invite ticked by a refused request', 2, Number((await query('select count(*) from invites where server_id = $1 and for_group', [S]))[0].count))
} finally {
  for (const id of bots) await http(A.cookie, 'DELETE', `/api/bots/${id}`)
  for (const id of demos) await http(E.cookie, 'DELETE', `/api/instance/demo-accounts/${id}`)
  await query('update instance_settings set server_group_invites = $1, server_invites_create_accounts = $2 where id = 1', [settingBefore.server_group_invites, settingBefore.server_invites_create_accounts])
}

// --- cleanup
await http(A.cookie, 'DELETE', `/api/servers/${S}`)
let cleaned = 0
for (const u of [...Object.values(users), ...racers]) cleaned += (await deleteAccount(u)).status === 200
check('cleanup: all test users deleted', 13, cleaned)
await finish()
