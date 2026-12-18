// 0.9.10: public servers. A Master asks, an Admin decides with a reason
// (a Master who decides turns it on), the server is listed on Find a
// server and joined without an invite, through what an invite checks.
import { check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, setRank, joinByInvite, checkAnswer, cookieOf, PASSWORD, BASE, ORIGIN } from './helpers.mjs'

const P = 'it-public'
await cleanupLeftovers(P)
const users = [], made = []
const anon = async (path) => { const r = await fetch(`${BASE}${path}`, { headers: { origin: ORIGIN } }); return { status: r.status, json: await r.json().catch(() => null) } }

const [instanceBefore] = await query(`select public_servers from instance_settings where id = 1`)
await query(`update instance_settings set public_servers = true where id = 1`)
try {
  const M = await signUp(P, 'm', 'Mara Master')          // a Host: owns a server, no say over what's public
  const A = await signUp(P, 'a', 'Ada Admin')
  const S = await signUp(P, 's', 'Sam Stranger', { host: false })
  const B = await signUp(P, 'b', 'Bo Banned', { host: false })
  users.push(M, A, S, B)
  await setRank(A.id, 'admin')

  const created = (await http(M.cookie, 'POST', '/api/servers', { name: 'Garden Club' })).json
  const serverId = created.server.id
  made.push(serverId)
  await http(M.cookie, 'PATCH', `/api/servers/${serverId}`, { description: 'Plots, seeds and the Saturday work parties.' })

  // ------------------------------------------------------------ the Master asks
  const state0 = (await http(M.cookie, 'GET', `/api/servers/${serverId}/public`)).json.public
  check('not public to start with; a Host can ask, not decide', [false, null, true, false], [state0.public, state0.askedAt, state0.allowed, state0.decides])
  check('a Host can’t turn it on', 403, (await http(M.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'on' })).status)
  // Only the Master lists their own server (0.9.18): an Admin who manages someone else's server there asks like anyone
  await joinByInvite(M, serverId, A)
  const [runner] = await query(`insert into roles (server_id, name, permissions, position) values ($1, 'Runner', ${1n << 12n}, 3) returning id`, [serverId])
  await query(`insert into member_roles (user_id, server_id, role_id) values ($1, $2, $3)`, [A.id, serverId, runner.id])
  check('an Admin with Manage server in someone else’s server doesn’t decide there, and can’t turn it on', [false, 403, false],
    [(await http(A.cookie, 'GET', `/api/servers/${serverId}/public`)).json.public?.decides, (await http(A.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'on' })).status,
      (await query(`select public from servers where id = $1`, [serverId]))[0].public])
  check('…and their asking is an ask', [false, true], await http(A.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'ask' }).then((r) => [r.json?.public?.public, !!r.json?.public?.askedAt]))
  await http(A.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'withdraw' })
  await http(A.cookie, 'DELETE', `/api/servers/${serverId}/leave`)
  check('nothing to find yet', [], (await http(S.cookie, 'GET', '/api/public-servers')).json.servers)
  check('a stranger can’t join a server that isn’t public', 404, (await http(S.cookie, 'POST', `/api/public-servers/${serverId}/join`)).status)
  const asked = (await http(M.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'ask' })).json.public
  check('asked', [false, true], [asked.public, !!asked.askedAt])
  // bit: instance PUBLIC_SERVERS refused
  check('a stranger can’t see the Admin’s list', 403, (await http(S.cookie, 'GET', '/api/instance/public-servers')).status)
  const list1 = (await http(A.cookie, 'GET', '/api/instance/public-servers')).json
  // bit: instance PUBLIC_SERVERS granted
  check('the Admin sees the request, with the server and who asked', [['Garden Club'], 'Mara Master', 1, []], [list1.asking.map((s) => s.name), list1.asking[0]?.owner.name, list1.asking[0]?.memberCount, list1.listed])

  // ------------------------------------------------------------ declined, with a reason
  check('declined, with a reason the Master reads', 200, (await http(A.cookie, 'POST', `/api/instance/public-servers/${serverId}/decline`, { note: 'Write the rules first, then ask again.' })).status)
  const declined = (await http(M.cookie, 'GET', `/api/servers/${serverId}/public`)).json.public
  check('the Master sees the decision and the reason', [false, null, 'declined', 'Write the rules first, then ask again.'], [declined.public, declined.askedAt, declined.outcome, declined.note])
  const notices1 = (await http(M.cookie, 'GET', '/api/users/me/notices')).json.notices
  check('…and was told', true, notices1.some((n) => n.kind === 'public-server' && /declined making Garden Club public/.test(n.text) && /Write the rules first/.test(n.text)))
  check('declining what nobody asked for', 409, (await http(A.cookie, 'POST', `/api/instance/public-servers/${serverId}/decline`, {})).status)

  // ------------------------------------------------------------ only what its Master asked for (0.9.18)
  // A holder of Public servers approves a request; nobody's server is listed without one (decline already said so)
  const unasked = await http(A.cookie, 'POST', `/api/instance/public-servers/${serverId}/approve`, {})
  check('approving a server nobody asked for is refused, and it stays off the list', [409, 'Nobody is asking for that server to be public.', false, 0],
    [unasked.status, unasked.json?.message, (await query(`select public from servers where id = $1`, [serverId]))[0].public, (await query(`select 1 from invites where server_id = $1 and public_join`, [serverId])).length])
  await http(M.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'ask' })
  await http(M.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'withdraw' })
  check('…nor one whose Master asked and took it back', [409, false],
    [(await http(A.cookie, 'POST', `/api/instance/public-servers/${serverId}/approve`, {})).status, (await query(`select public from servers where id = $1`, [serverId]))[0].public])

  // ------------------------------------------------------------ asked again, approved
  await http(M.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'ask' })
  check('asking again clears the old decision', [true, null], (({ askedAt, outcome }) => [!!askedAt, outcome])((await http(M.cookie, 'GET', `/api/servers/${serverId}/public`)).json.public))
  const approved = (await http(A.cookie, 'POST', `/api/instance/public-servers/${serverId}/approve`, {})).json
  check('approved: listed, no longer asking', [[], ['Garden Club']], [approved.asking, approved.listed.map((s) => s.name)])
  const on = (await http(M.cookie, 'GET', `/api/servers/${serverId}/public`)).json.public
  check('public, since now', [true, true, null], [on.public, !!on.publicSince, on.outcome])
  check('the Master was told it was approved', true, (await http(M.cookie, 'GET', '/api/users/me/notices')).json.notices.some((n) => n.kind === 'public-server' && /Garden Club is public now/.test(n.text)))
  check('the instance says there is something to find', [true, true], (({ publicServers, hasPublicServers }) => [publicServers, hasPublicServers])((await anon('/api/instance')).json.instance))

  // ------------------------------------------------------------ found, and joined
  const found = (await http(S.cookie, 'GET', '/api/public-servers')).json.servers
  check('found by a stranger: the card with its member count, not a member yet', [['Garden Club'], 'Plots, seeds and the Saturday work parties.', 1, false], [found.map((s) => s.name), found[0]?.description, found[0]?.memberCount, found[0]?.member])
  check('found by search', [1, 0], [(await http(S.cookie, 'GET', '/api/public-servers?q=garden')).json.servers.length, (await http(S.cookie, 'GET', '/api/public-servers?q=chess')).json.servers.length])
  check('its page, signed out', ['Garden Club', 200], (({ status, json }) => [json?.server?.name, status])(await anon(`/api/public-servers/${serverId}`)))
  check('signed out, no member flag', undefined, (await anon(`/api/public-servers/${serverId}`)).json.server.member)
  check('the member count is the Master’s to show', null, (await http(M.cookie, 'PUT', `/api/servers/${serverId}/public`, { showMemberCount: false })).json.public.showMemberCount || (await http(S.cookie, 'GET', '/api/public-servers')).json.servers[0].memberCount)
  await http(M.cookie, 'PUT', `/api/servers/${serverId}/public`, { showMemberCount: true })
  // A ban holds, as it would for an invite.
  await query(`insert into server_bans (server_id, user_id, banned_by_id, reason) values ($1, $2, $3, 'Trampled the beds') on conflict do nothing`, [serverId, B.id, M.id])
  check('banned: can’t join', 403, (await http(B.cookie, 'POST', `/api/public-servers/${serverId}/join`)).status)
  check('signed out: can’t join', 401, (await fetch(`${BASE}/api/public-servers/${serverId}/join`, { method: 'POST', headers: { origin: ORIGIN } })).status)
  const joined = (await http(S.cookie, 'POST', `/api/public-servers/${serverId}/join`)).json
  check('a stranger joins without an invite and lands in a channel', [serverId, true, false], [joined.serverId, !!joined.channelId, joined.alreadyMember])
  check('joined: in the member list', 2, (await http(A.cookie, 'GET', '/api/instance/public-servers')).json.listed[0]?.memberCount)
  check('joining again says so', true, (await http(S.cookie, 'POST', `/api/public-servers/${serverId}/join`)).json.alreadyMember)
  check('…and the card knows', true, (await http(S.cookie, 'GET', '/api/public-servers')).json.servers[0].member)

  // ------------------------------------------------------------ reported, marked, taken off
  check('a member can report a public server to the Admins', [201, 'instance'], (({ status, json }) => [status, json?.to])(await http(S.cookie, 'POST', '/api/reports', { publicServerId: serverId, reason: 'spam', details: 'Not a garden club' })))
  const reports = (await http(A.cookie, 'GET', '/api/instance/reports')).json.reports ?? (await http(A.cookie, 'GET', '/api/instance/reports')).json
  const rep = (Array.isArray(reports) ? reports : []).find((r) => r.kind === 'server' && r.serverId === serverId)
  check('…as a report of the server, with its name and description', ['Garden Club', 'a public server', 'Plots, seeds and the Saturday work parties.'], [rep?.target?.name, rep?.message?.where, rep?.message?.content])
  check('the Master can’t report their own server', 400, (await http(M.cookie, 'POST', '/api/reports', { publicServerId: serverId, reason: 'spam' })).status)
  await http(A.cookie, 'PUT', `/api/instance/public-servers/${serverId}`, { ageRestricted: true })
  check('age-restricted: off the signed-out list, still found signed in', [0, 1], [(await anon('/api/public-servers')).json.servers.length, (await http(S.cookie, 'GET', '/api/public-servers')).json.servers.length])

  // ------------------------------------------------------------ an 18+ server signed out: its name only (0.10.0, S73)
  // Everything it says and shows of itself, set: a description (above), an icon, a banner, a tour, its member count
  await http(M.cookie, 'PUT', `/api/servers/${serverId}/invites/vanity`, { slug: `garden-${Date.now().toString(36)}` })
  const adultSlug = (await http(M.cookie, 'GET', `/api/servers/${serverId}/invites/vanity`)).json.vanity.slug
  await query(`update servers set icon_url = '/media/icons/it-public/icon.webp', icon_style = 'upload', icon_color = 'moss', icon_label = 'GC', banner_url = '/media/banners/it-public/banner.webp', banner_design = null where id = $1`, [serverId])
  await query(`insert into server_tours (server_id, video_url, poster_url, content_type, duration_ms, bytes) values ($1, '/media/tours/it-public/tour.mp4', '/media/tours/it-public/poster.webp', 'video/mp4', 90000, 1000) on conflict do nothing`, [serverId])
  const [{ code: adultJoin }] = await query(`select code from invites where server_id = $1 and public_join`, [serverId])
  const blank = ['bannerDesign', 'bannerUrl', 'description', 'iconColor', 'iconLabel', 'iconStyle', 'iconUrl', 'joinCode', 'memberCount', 'tour']
  const html = async (path) => { const r = await fetch(`${BASE}${path}`, { headers: { origin: ORIGIN } }); return { status: r.status, text: await r.text() } }
  const at50 = (f) => Promise.all(Array.from({ length: 50 }, f))
  const [pages, bySlug, byId] = await Promise.all([at50(() => html(`/s/${adultSlug}`)), at50(() => anon(`/api/public-servers/${adultSlug}`)), at50(() => anon(`/api/public-servers/${serverId}`))])
  const said = (text) => [text.includes('Plots, seeds'), text.includes('/api/public/press/join'), text.includes('/media/'), text.includes(adultJoin)]
  check('signed out, 50 at once to its page: 200, its name, none of its description, Join, pictures or invite', [[200], [true], [[false, false, false, false]]],
    [[...new Set(pages.map((p) => p.status))], [...new Set(pages.map((p) => p.text.includes('Garden Club')))], [...new Set(pages.map((p) => JSON.stringify(said(p.text))))].map((x) => JSON.parse(x))])
  check('…that it’s for people 18 and older, Sign in back to it, the instance’s icon in shared links, and noindex', [true, true, true, true, true],
    [pages[0].text.includes('For people 18 and older.'), pages[0].text.includes(`href="/login?next=%2Fs%2F${adultSlug}"`), /og:image" content="[^"]*\/icon-512\.png"/.test(pages[0].text), pages[0].text.includes('<meta name="robots" content="noindex">'), /name="description" content="An 18\+ server on /.test(pages[0].text)])
  const cards = [...bySlug, ...byId]
  check('…and 100 to its card by its word and its id: 200, its name, the ten fields null, its keys kept', [[200], ['Garden Club'], [true], [16]],
    [[...new Set(cards.map((c) => c.status))], [...new Set(cards.map((c) => c.json?.server?.name))], [...new Set(cards.map((c) => blank.every((k) => c.json?.server?.[k] === null)))], [...new Set(cards.map((c) => Object.keys(c.json?.server ?? {}).length))]])
  check('…nor its invite’s code anywhere in them', false, cards.some((c) => JSON.stringify(c.json).includes(adultJoin)))
  // …nor by its invites' preview (fix round 1): its vanity word is the page's address, and its hidden Join invite
  // Sam has said he's 18 or older (fix round 2: someone signed in who hasn't sees less, below)
  await query(`update "user" set adult = true where id = $1`, [S.id])
  const byInvite = await Promise.all([adultSlug, adultJoin].map((code) => anon(`/api/invites/${code}`)))
  check('…and its invites\' preview signed out, by its word or its Join invite: the name only, no icon, member count or inviter', [[200, 200], ['Garden Club', 'Garden Club'], [true, true]],
    [byInvite.map((r) => r.status), byInvite.map((r) => r.json?.server?.name), byInvite.map((r) => r.json?.server?.iconUrl === null && r.json?.server?.iconColor === null && r.json?.server?.memberCount === null && r.json?.inviter === null)])
  check('…signed in having said 18 or older, the whole preview', ['/media/icons/it-public/icon.webp', true, 'Mara Master'], await http(S.cookie, 'GET', `/api/invites/${adultSlug}`).then((r) => [r.json?.server?.iconUrl, r.json?.server?.memberCount > 0, r.json?.inviter?.name]))
  const press = await fetch(`${BASE}/api/public/press/join/${adultSlug}`, { redirect: 'manual', headers: { origin: ORIGIN } })
  check('Join pressed signed out goes back to its page, not to its invite', [303, `/s/${adultSlug}`], [press.status, press.headers.get('location')])
  // Three who look (fix round 2): signed out (above), signed in without the age answer, signed in with it
  const K = await signUp(P, 'k', 'Kit Unsaid', { host: false })
  users.push(K)
  await query(`update "user" set adult = null where id = $1`, [K.id])
  await query(`update "user" set adult = true where id = $1`, [S.id])
  const unsaid = await Promise.all([adultSlug, serverId].map((key) => http(K.cookie, 'GET', `/api/public-servers/${key}`)))
  const unsaidOthers = blank.filter((k) => k !== 'description')
  check('signed in without having said 18 or older: its name and description, nothing more (no pictures, members or Join invite)', [[200, 200], ['Garden Club', 'Garden Club'], ['Plots, seeds and the Saturday work parties.', 'Plots, seeds and the Saturday work parties.'], [true, true]],
    [unsaid.map((r) => r.status), unsaid.map((r) => r.json?.server?.name), unsaid.map((r) => r.json?.server?.description), unsaid.map((r) => unsaidOthers.every((k) => r.json?.server?.[k] === null))])
  check('…and Find a server lists it the same way for them', ['Plots, seeds and the Saturday work parties.', null, null], await http(K.cookie, 'GET', '/api/public-servers').then((r) => { const c = r.json?.servers?.find((x) => x.id === serverId); return [c?.description, c?.iconUrl, c?.joinCode] }))
  // Every way in refused until the answer (fix round 3): Join by id, and an invite
  const joinBefore = await http(K.cookie, 'POST', `/api/public-servers/${serverId}/join`)
  const inviteBefore = await http(K.cookie, 'POST', `/api/invites/${adultSlug}/accept`)
  const joinIdBefore = await http(K.cookie, 'POST', `/api/invites/${adultJoin}/accept`)
  check('signed in without the age answer: Join by id and its invites refused, 403 SAY_ADULT; not a member', [[403, 'SAY_ADULT'], [403, 'SAY_ADULT'], [403, 'SAY_ADULT'], 0],
    [[joinBefore.status, joinBefore.json?.code], [inviteBefore.status, inviteBefore.json?.code], [joinIdBefore.status, joinIdBefore.json?.code], (await query(`select count(*)::int n from server_members where server_id = $1 and user_id = $2`, [serverId, K.id]))[0].n])
  const unsaidInvite = await http(K.cookie, 'GET', `/api/invites/${adultSlug}`)
  check('…its invites\' preview: the name only', ['Garden Club', null, null, null], [unsaidInvite.json?.server?.name, unsaidInvite.json?.server?.iconUrl, unsaidInvite.json?.server?.memberCount, unsaidInvite.json?.inviter])
  // A member who never answered sees their server whole (fix round 4); a dead invite answers as dead, whatever server
  const D = await signUp(P, 'd', 'Dee Never', { host: false })
  users.push(D)
  await query(`insert into server_members (server_id, user_id) values ($1, $2) on conflict do nothing`, [serverId, D.id])
  await query(`update "user" set adult = null where id = $1`, [D.id])
  check('a member who never answered: the whole card and the whole invite preview', [true, true],
    [(await http(D.cookie, 'GET', `/api/public-servers/${serverId}`)).json?.server?.iconUrl !== null, (await http(D.cookie, 'GET', `/api/invites/${adultSlug}`)).json?.server?.iconUrl !== null])
  const deadCode = `dead${Date.now().toString(36)}`
  await query(`insert into invites (code, server_id, created_by_id, expires_at) values ($1, $2, $3, now() - interval '1 day')`, [deadCode, serverId, M.id])
  check('a dead invite to an 18+ server answers as dead (410), not SAY_ADULT', 410, (await http(K.cookie, 'POST', `/api/invites/${deadCode}/accept`)).status)
  // A private 18+ server (no page): its invite refused until the answer, then it joins
  const priv = (await http(M.cookie, 'POST', '/api/servers', { name: 'Private Grown-ups' })).json.server.id
  made.push(priv)
  await query(`update servers set age_restricted = true where id = $1`, [priv])
  const privCode = (await http(M.cookie, 'POST', `/api/servers/${priv}/invites`, {})).json.invite.code
  const L = await signUp(P, 'l', 'Lee Later', { host: false })
  users.push(L)
  await query(`update "user" set adult = null where id = $1`, [L.id])
  const privBefore = await http(L.cookie, 'POST', `/api/invites/${privCode}/accept`)
  await http(L.cookie, 'PUT', '/api/users/me/adult', { adult: true })
  const privAfter = await http(L.cookie, 'POST', `/api/invites/${privCode}/accept`)
  check('a private 18+ server\'s invite: SAY_ADULT, then after a yes it joins', [403, 'SAY_ADULT', 'This server is for people 18 and older. Say you’re 18 or older to join.', 200], [privBefore.status, privBefore.json?.code, privBefore.json?.error, privAfter.status])
  // Signing up through a one-use invite to the 18+ server: the account is made, not joined, the use given back; after a
  // yes, the same invite joins it
  const oneUse = `one${Date.now().toString(36)}`
  await query(`insert into invites (code, server_id, created_by_id, max_uses) values ($1, $2, $3, 1)`, [oneUse, serverId, M.id])
  const newEmail = `${P}-fresh-${Date.now()}@test.local`
  const made18 = await http(null, 'POST', '/api/auth/sign-up/email', { email: newEmail, password: PASSWORD, name: 'Fresh Face', inviteCode: oneUse, acceptAbout: true }, await checkAnswer('sign-up'))
  const N = { id: made18.json?.user?.id, email: newEmail, cookie: cookieOf(made18) }
  if (N.id) users.push(N)
  const [use] = await query(`select use_count from invites where code = $1`, [oneUse])
  const memberAfterSignUp = N.id ? (await query(`select count(*)::int n from server_members where server_id = $1 and user_id = $2`, [serverId, N.id]))[0].n : -1
  const firstAccept = await http(N.cookie, 'POST', `/api/invites/${oneUse}/accept`)
  // (fix round 5) The one-use invite reads used up, and expired too: the newcomer's place is held all the same; a second
  // sign-up through it is refused, and another account can't use it
  const second18 = await http(null, 'POST', '/api/auth/sign-up/email', { email: `${P}-second-${Date.now()}@test.local`, password: PASSWORD, name: 'Second Face', inviteCode: oneUse, acceptAbout: true }, await checkAnswer('sign-up'))
  if (second18.json?.user?.id) users.push({ id: second18.json.user.id, email: `${P}-second`, cookie: cookieOf(second18) })
  await query(`update "user" set adult = true where id = $1`, [L.id])
  const otherAccept = await http(L.cookie, 'POST', `/api/invites/${oneUse}/accept`)
  check('a second sign-up through the used one-use invite is refused, and another account (said 18+) can\'t take the held place', [true, 410, 0],
    [second18.status !== 200, otherAccept.status, (await query(`select count(*)::int n from server_members where server_id = $1 and user_id = $2`, [serverId, L.id]))[0].n])
  await query(`update invites set expires_at = now() - interval '1 minute' where code = $1`, [oneUse])
  await http(N.cookie, 'PUT', '/api/users/me/adult', { adult: true })
  const secondAccept = await http(N.cookie, 'POST', `/api/invites/${oneUse}/accept`)
  check('signing up through a one-use invite to an 18+ server: made, not joined, the use taken; SAY_ADULT, then after a yes the invite joins', [200, 1, 0, 403, 200, false],
    [made18.status, use?.use_count, memberAfterSignUp, firstAccept.status, secondAccept.status, secondAccept.json?.alreadyMember])
  check('…without a second use, and its held place cleared', [1, 0], [(await query(`select use_count from invites where code = $1`, [oneUse]))[0].use_count, (await query(`select count(*)::int n from held_joins where user_id = $1`, [N.id]))[0].n])
  // A one-use host invite to the 18+ server: one Host, its use kept counted
  const [creator] = await query(`select id from "user" where role = 'creator' limit 1`)
  const hostCode = `host${Date.now().toString(36)}`
  await query(`insert into invites (code, server_id, created_by_id, max_uses, grants_host) values ($1, $2, $3, 1, true)`, [hostCode, serverId, creator.id])
  // As a Host's own host invite is counted against their month (its used_at set when it's used)
  await query(`insert into host_invite_counts (user_id, invite_id) select $1, id from invites where code = $2`, [M.id, hostCode])
  const hostRoles = []
  for (let i = 0; i < 2; i++) {
    const r = await http(null, 'POST', '/api/auth/sign-up/email', { email: `${P}-host${i}-${Date.now()}@test.local`, password: PASSWORD, name: `Host ${i}`, inviteCode: hostCode, acceptAbout: true }, await checkAnswer('sign-up'))
    if (r.json?.user?.id) { users.push({ id: r.json.user.id, email: `${P}-host${i}`, cookie: cookieOf(r) }); hostRoles.push((await query(`select r.builtin from "user" u join instance_roles r on r.id = u.instance_role_id where u.id = $1`, [r.json.user.id]))[0]?.builtin) } else hostRoles.push(r.status)
  }
  const [hostCount] = await query(`select count(*)::int n, count(used_at)::int used from host_invite_counts where invite_id = (select id from invites where code = $1)`, [hostCode])
  check('a one-use host invite to an 18+ server makes one Host, its use kept counted', [1, true, 1], [hostRoles.filter((x) => x === 'host').length, typeof hostRoles[1] === 'number', hostCount?.used])
  check('…and its own answer reads back', [{ adult: true }, { adult: null }], [(await http(N.cookie, 'GET', '/api/users/me/adult')).json, (await http(K.cookie, 'GET', '/api/users/me/adult')).json])
  // A yes, then: the whole card, and Join works
  check('…once they say they\'re 18 or older: the whole card, and Join by id lets them in', [200, true, 200, false],
    await (async () => { const a = await http(K.cookie, 'PUT', '/api/users/me/adult', { adult: true }); const c = (await http(K.cookie, 'GET', `/api/public-servers/${serverId}`)).json?.server; const j = await http(K.cookie, 'POST', `/api/public-servers/${serverId}/join`); return [a.status, c?.joinCode === adultJoin && c?.iconUrl !== null, j.status, j.json?.alreadyMember] })())
  const inside = (await http(S.cookie, 'GET', `/api/public-servers/${adultSlug}`)).json?.server
  check('signed in having said 18 or older, the whole card: description, icon, banner, tour, members, its Join', ['Plots, seeds and the Saturday work parties.', '/media/icons/it-public/icon.webp', '/media/banners/it-public/banner.webp', 90000, true, adultJoin],
    [inside?.description, inside?.iconUrl, inside?.bannerUrl, inside?.tour?.durationMs, inside?.memberCount > 0, inside?.joinCode])
  await query(`update servers set icon_url = null, icon_style = null, banner_url = null where id = $1`, [serverId])
  await query(`delete from server_tours where server_id = $1`, [serverId])
  await http(A.cookie, 'PUT', `/api/instance/public-servers/${serverId}`, { ageRestricted: false })
  check('signed out, the list is there', 1, (await anon('/api/public-servers')).json.servers.length)
  const removed = (await http(A.cookie, 'POST', `/api/instance/public-servers/${serverId}/remove`, { note: 'Too many reports this week.' })).json
  check('taken off the list', [], removed.listed)
  const off = (await http(M.cookie, 'GET', `/api/servers/${serverId}/public`)).json.public
  check('the Master sees why, and the members keep their place', [false, 'removed', 'Too many reports this week.', true], [off.public, off.outcome, off.note, (await http(S.cookie, 'GET', '/api/servers')).json.servers.some((s) => s.id === serverId)])
  check('removing what isn’t listed', 409, (await http(A.cookie, 'POST', `/api/instance/public-servers/${serverId}/remove`, {})).status)

  // ------------------------------------------------------------ an Admin's own server, and the instance switch
  const own = (await http(A.cookie, 'POST', '/api/servers', { name: 'Chess Nights' })).json.server.id
  made.push(own)
  const onNow = (await http(A.cookie, 'PUT', `/api/servers/${own}/public`, { action: 'ask' })).json.public
  check('a Master who decides goes public at once', [true, true, null], [onNow.public, onNow.decides, onNow.askedAt])
  check('…and off again', false, (await http(A.cookie, 'PUT', `/api/servers/${own}/public`, { action: 'off' })).json.public.public)
  await http(A.cookie, 'PUT', `/api/servers/${own}/public`, { action: 'on' })
  check('the instance switch needs Manage access', 403, (await http(M.cookie, 'PATCH', '/api/instance', { publicServers: false })).status)
  check('off: nothing is found, nobody joins, asking is refused', [200, [], 404, 409], [
    (await http(A.cookie, 'PATCH', '/api/instance', { publicServers: false })).status,
    (await http(S.cookie, 'GET', '/api/public-servers')).json.servers,
    (await http(S.cookie, 'POST', `/api/public-servers/${own}/join`)).status,
    (await http(M.cookie, 'PUT', `/api/servers/${serverId}/public`, { action: 'ask' })).status,
  ])
  check('the instance says so', [false, true], (({ publicServers, hasPublicServers }) => [publicServers, hasPublicServers])((await anon('/api/instance')).json.instance))
  await http(A.cookie, 'PATCH', '/api/instance', { publicServers: true })
  const actions = await query(`select action from audit_log where server_id in ($1, $2) and action like 'server.public.%' order by created_at`, [serverId, own])
  check('every step is in the audit log', ['server.public.ask', 'server.public.ask', 'server.public.decline', 'server.public.ask', 'server.public.ask', 'server.public.approve', 'server.public.age-restricted', 'server.public.age-restricted', 'server.public.remove', 'server.public.on', 'server.public.off', 'server.public.on'], actions.map((a) => a.action))

  // ------------------------------------------------------------ the last public server deleted (0.9.18)
  // The instance stops saying there's something to find; only where this suite's are the only public servers
  const others = (await query(`select count(*)::int as n from servers where public and not (id = any($1))`, [made]))[0].n
  check('the public one, deleted by its Master', 204, (await http(A.cookie, 'DELETE', `/api/servers/${own}`)).status)
  check('…the instance no longer says there is something to find', others > 0, (await anon('/api/instance')).json.instance.hasPublicServers)
} finally {
  await query(`update instance_settings set public_servers = $1 where id = 1`, [instanceBefore.public_servers])
  for (const id of made) await query(`delete from servers where id = $1`, [id])
  for (const u of users) await deleteAccount(u)
}
await finish()
