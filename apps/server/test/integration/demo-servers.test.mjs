// 0.9.19: demo servers. Marked on Instance admin → Servers by whoever holds Public servers, audited, and by nobody in
// the server itself; the Demo tag beside its name on its cards and pages (the API's and the plain HTML ones), and the
// help channel its demo accounts' cards point to, which goes when its channel does.
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, connect, joinByInvite, confirm, sleep, setRank, BASE, ORIGIN } from './helpers.mjs'

const P = 'it-p5-demosrv'
await cleanupLeftovers(P)
const users = [], sockets = [], roles = [], demoIds = []
const get = async (path) => { const r = await fetch(`${BASE}${path}`, { headers: { origin: ORIGIN } }); return { status: r.status, text: await r.text() } }
const [before] = await query(`select public_servers, landing_page from instance_settings where id = 1`)
await query(`update instance_settings set public_servers = true, landing_page = true where id = 1`)
try {
  const A = await signUp(P, 'a', 'Ada Admin')
  const M = await signUp(P, 'm', 'Max Master')
  const V = await signUp(P, 'v', 'Vi Viewer', { host: false })
  const C = await signUp(P, 'c', 'Cy Member', { host: false })
  users.push(A, M, V, C)
  await setRank(A.id, 'admin')
  // Vi sees every server (View servers) but doesn't decide which are public
  const role = (await http(A.cookie, 'POST', '/api/instance/roles', { name: `Viewers ${Date.now()}`, permissions: 1 << 12 })).json.role
  roles.push(role.id)
  await query(`update "user" set instance_role_id = $2 where id = $1`, [V.id, role.id])
  const name = `Tour Club ${Date.now()}`
  const made = (await http(M.cookie, 'POST', '/api/servers', { name })).json
  const serverId = made.server.id, chat = made.defaultChannelId
  const sayHi = (await http(M.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'say-hi', type: 'text' })).json.channel
  const voice = (await http(M.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'try-a-call', type: 'voice' })).json.channel
  const staff = (await http(M.cookie, 'POST', `/api/servers/${serverId}/channels`, { name: 'staff-room', type: 'text', isPrivate: true })).json.channel
  await joinByInvite(M, serverId, C)
  const other = (await http(A.cookie, 'POST', '/api/servers', { name: `Elsewhere ${Date.now()}` })).json
  // Two demo accounts in it, so the dialog can say how many
  await confirm(A)
  for (const n of ['Mara Tour', 'Jonas Tour']) {
    const d = (await http(A.cookie, 'POST', '/api/instance/demo-accounts', { name: n })).json
    demoIds.push(d.user.id)
    await query(`insert into server_members (server_id, user_id) values ($1, $2)`, [serverId, d.user.id])
  }
  // Public, with its own word, so its card and pages exist
  await http(M.cookie, 'PUT', `/api/servers/${serverId}/invites/vanity`, { slug: `tour-${Date.now().toString(36)}` })
  const slug = (await http(M.cookie, 'GET', `/api/servers/${serverId}/invites/vanity`)).json.vanity.slug
  await query(`update servers set public = true, public_since = now() where id = $1`, [serverId])
  await http(A.cookie, 'PUT', `/api/instance/public-servers/${serverId}`, { ageRestricted: false })
  const listed = await http(A.cookie, 'GET', `/api/instance/public-servers`)
  if (!listed.json.listed.some((s) => s.id === serverId)) throw new Error('not listed')
  // Its hidden invite (made when it goes public through the routes): made here by turning it off and on as the Master who holds the permission
  await query(`update servers set public = false, public_since = null where id = $1`, [serverId])
  await setRank(M.id, 'admin')
  await http(M.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'on' })
  await setRank(M.id, 'host')

  const row = async (who = A) => (await http(who.cookie, 'GET', '/api/instance/servers')).json.servers?.find((s) => s.id === serverId)
  const card = async (who) => (await http(who?.cookie ?? null, 'GET', `/api/public-servers/${slug}`)).json?.server
  const listCard = async (who) => (await http(who?.cookie ?? null, 'GET', '/api/public-servers')).json?.servers?.find((s) => s.id === serverId)
  const mine = async (who) => (await http(who.cookie, 'GET', '/api/servers')).json.servers.find((s) => s.id === serverId)

  // ------------------------------------------------------------ before
  check('an ordinary server: demoAt null on Instance admin → Servers, with how many demo accounts it holds', [null, null, 2], await row().then((r) => [r?.demoAt, r?.demoHelpChannelId, r?.demoAccounts]))
  check('…no tag on its card, signed in or out', [false, false, false], [(await card(C))?.demo, (await card(null))?.demo, (await listCard(null))?.demo])
  check('…and none in GET /api/servers', null, (await mine(C))?.demoAt)

  // ------------------------------------------------------------ who may mark it
  check('a member (no instance permission) can’t mark it', 403, (await http(C.cookie, 'POST', `/api/instance/servers/${serverId}/demo`, {})).status)
  check('…nor its Master', 403, (await http(M.cookie, 'POST', `/api/instance/servers/${serverId}/demo`, {})).status)
  check('View servers opens the Servers page…', true, !!(await row(V)))
  check('…but marking needs Public servers', [403, 403, 403], [
    (await http(V.cookie, 'POST', `/api/instance/servers/${serverId}/demo`, {})).status,
    (await http(V.cookie, 'GET', `/api/instance/servers/${serverId}/demo`)).status,
    (await http(V.cookie, 'DELETE', `/api/instance/servers/${serverId}/demo`)).status])
  check('a server that isn’t there', 404, (await http(A.cookie, 'POST', '/api/instance/servers/00000000-0000-4000-8000-000000000000/demo', {})).status)

  // ------------------------------------------------------------ the dialog's facts
  const facts = (await http(A.cookie, 'GET', `/api/instance/servers/${serverId}/demo`)).json
  check('the Mark dialog learns how many demo accounts it holds and the channels a help channel may be (where people write)', [2, null, true, true, false],
    [facts.demoAccounts, facts.demoAt, facts.channels.some((c) => c.id === chat), facts.channels.some((c) => c.id === sayHi.id), facts.channels.some((c) => c.id === voice.id)])
  check('…but not a private channel: not offered, so its name isn’t shown to whoever marks it', [true, false], [staff?.isPrivate === true || (await query(`select is_private from channels where id = $1`, [staff.id]))[0]?.is_private, facts.channels.some((c) => c.id === staff.id || c.name === 'staff-room')])
  check('…and refused', 400, (await http(A.cookie, 'POST', `/api/instance/servers/${serverId}/demo`, { helpChannelId: staff.id })).status)
  check('a voice channel isn’t a help channel', 400, (await http(A.cookie, 'POST', `/api/instance/servers/${serverId}/demo`, { helpChannelId: voice.id })).status)
  check('…nor another server’s channel', 400, (await http(A.cookie, 'POST', `/api/instance/servers/${serverId}/demo`, { helpChannelId: other.defaultChannelId })).status)
  check('…nor something that isn’t an id', 400, (await http(A.cookie, 'POST', `/api/instance/servers/${serverId}/demo`, { helpChannelId: 'say-hi' })).status)
  check('…and none of those marked it', null, (await row())?.demoAt)

  // ------------------------------------------------------------ marking it
  const cs = await connect(C)
  sockets.push(cs)
  const updates = []
  cs.on('server:updated', (u) => updates.push(u))
  await sleep(300)
  const marked = await http(A.cookie, 'POST', `/api/instance/servers/${serverId}/demo`, { helpChannelId: sayHi.id })
  check('an Admin marks it a demo server, with #say-hi as its help channel', [200, true, sayHi.id, 2], [marked.status, !!marked.json?.demoAt, marked.json?.helpChannelId, marked.json?.demoAccounts])
  await sleep(400)
  const pushed = updates.find((u) => u.server?.id === serverId)
  check('its members’ open tabs hear it: server:updated carries demoAt and the help channel', [true, sayHi.id], [!!pushed?.server?.demoAt, pushed?.server?.demoHelpChannelId])
  check('in the audit log as server.demo, by the Admin, with the server’s and the channel’s names', [['server.demo', 'servers', A.id, name, 'say-hi', 2]],
    await query(`select action, category, actor_id, details from audit_log where server_id = $1 and action like 'server.demo%' order by created_at`, [serverId]).then((rows) => rows.map((r) => [r.action, r.category, r.actor_id, r.details.server, r.details.helpChannel, r.details.demoAccounts])))
  check('who marked it isn’t on the row (the audit log keeps it)', false, Object.keys((await query(`select * from servers where id = $1`, [serverId]))[0]).some((k) => /demo_(by|marked)/.test(k)))
  check('Instance admin → Servers shows it marked', [true, sayHi.id], await row().then((r) => [!!r?.demoAt, r?.demoHelpChannelId]))
  check('GET /api/servers: demoAt and the help channel, for the tag and the demo card’s note', [true, sayHi.id], await mine(C).then((s) => [!!s?.demoAt, s?.demoHelpChannelId]))
  check('…and GET /api/servers/:id', true, !!(await http(C.cookie, 'GET', `/api/servers/${serverId}`)).json.server?.demoAt)
  check('its card says demo: its page signed in and out, Find a server and the front page’s list', [true, true, true, true], [(await card(C))?.demo, (await card(null))?.demo, (await listCard(C))?.demo, (await listCard(null))?.demo])
  check('another server’s card doesn’t', false, (await http(A.cookie, 'GET', '/api/public-servers')).json.servers.filter((s) => s.id !== serverId).some((s) => s.demo))

  // ------------------------------------------------------------ the plain pages
  const page = await get(`/s/${slug}`)
  check('the public page: a Demo tag beside the <h1>', [200, true], [page.status, new RegExp(`<h1>${name}</h1><span class="dm"[^>]*>Demo</span>`).test(page.text)])
  const front = await get('/landing')
  const ours = front.text.split('<li class="card">').slice(1).find((c) => c.includes(name)) ?? ''
  check('the front page: a Demo tag beside its card’s <h3>, and none on the other cards', [200, true, false],
    [front.status, new RegExp(`<h3>${name}</h3><span class="dm"[^>]*>Demo</span>`).test(ours), front.text.split('<li class="card">').slice(1).filter((c) => !c.includes(name)).some((c) => c.includes('class="dm"'))])

  // ------------------------------------------------------------ its Master can't clear it
  const patched = await http(M.cookie, 'PATCH', `/api/servers/${serverId}`, { demoAt: null, demoHelpChannelId: null, description: 'A made-up club.' })
  check('the Master’s PATCH saves what it may and leaves the mark and the help channel alone', [200, 'A made-up club.', true, sayHi.id], [patched.status, patched.json?.server?.description, !!patched.json?.server?.demoAt, patched.json?.server?.demoHelpChannelId])
  check('…and nothing in Server settings can turn it off (no route takes it)', [403, 403], [(await http(M.cookie, 'DELETE', `/api/instance/servers/${serverId}/demo`)).status, (await http(C.cookie, 'DELETE', `/api/instance/servers/${serverId}/demo`)).status])

  // ------------------------------------------------------------ marked again, the help channel changed
  const firstAt = (await row())?.demoAt
  await sleep(20)
  const again = await http(A.cookie, 'POST', `/api/instance/servers/${serverId}/demo`, { helpChannelId: chat })
  check('marked again: the help channel changes and the date it was marked stays', [200, chat, firstAt], [again.status, again.json?.helpChannelId, (await row())?.demoAt])
  check('…audited again', 2, (await query(`select count(*)::int n from audit_log where server_id = $1 and action = 'server.demo'`, [serverId]))[0].n)
  const without = await http(A.cookie, 'POST', `/api/instance/servers/${serverId}/demo`, {})
  check('…and with none, the cards keep generic words', [200, null], [without.status, without.json?.helpChannelId])
  await http(A.cookie, 'POST', `/api/instance/servers/${serverId}/demo`, { helpChannelId: sayHi.id })

  // ------------------------------------------------------------ the help channel deleted
  await http(M.cookie, 'DELETE', `/api/servers/${serverId}/channels/${sayHi.id}`)
  check('deleting the help channel clears it; the mark stays', [true, null], await query(`select demo_at is not null marked, demo_help_channel_id from servers where id = $1`, [serverId]).then(([r]) => [r.marked, r.demo_help_channel_id]))

  // ------------------------------------------------------------ turned off
  updates.length = 0
  const off = await http(A.cookie, 'DELETE', `/api/instance/servers/${serverId}/demo`)
  check('turned off: no mark, no help channel; its demo accounts stay', [200, null, null, 2], [off.status, off.json?.demoAt, off.json?.helpChannelId, off.json?.demoAccounts])
  await sleep(400)
  check('…its members hear it', [true, null], ((u) => [!!u, u?.server?.demoAt])(updates.find((x) => x.server?.id === serverId)))
  check('…in the audit log as server.demo-off', 1, (await query(`select count(*)::int n from audit_log where server_id = $1 and action = 'server.demo-off' and actor_id = $2`, [serverId, A.id]))[0].n)
  check('…and the tag is gone from its card and both pages', [false, false, false], [(await card(null))?.demo, (await get(`/s/${slug}`)).text.includes('class="dm"'), ((await get('/landing')).text.split('<li class="card">').slice(1).find((c) => c.includes(name)) ?? '').includes('class="dm"')])
  check('turning off what isn’t marked does nothing more (no second audit)', [200, 1], [(await http(A.cookie, 'DELETE', `/api/instance/servers/${serverId}/demo`)).status, (await query(`select count(*)::int n from audit_log where server_id = $1 and action = 'server.demo-off'`, [serverId]))[0].n])
  await http(A.cookie, 'DELETE', `/api/servers/${other.server.id}`)
  await http(M.cookie, 'DELETE', `/api/servers/${serverId}`)
} finally {
  for (const s of sockets) s.disconnect()
  for (const id of demoIds) await query(`delete from "user" where id = $1`, [id])
  for (const id of roles) await query(`update "user" set instance_role_id = null where instance_role_id = $1`, [id]).then(() => query(`delete from instance_roles where id = $1`, [id]))
  for (const u of users) await deleteAccount(u)
  await query(`update instance_settings set public_servers = $1, landing_page = $2 where id = 1`, [before.public_servers, before.landing_page])
}
await finish()
