// 0.9.19, part nine: badges. Part 1, the instance's (Instance admin → Badges, /api/instance/badges): the built-in four
// seeded, read by any instance admin and changed by Manage users; making one with an icon and a colour or a picture
// (still and round), its limits; giving many at once with an audit entry for each person, by the rank rule or to
// yourself, never to a bot or a demo account; taking away and Undo; a built-in's words and switch; deleting; what the
// socket says; the Users page's rows. Part 2, a server's (Server settings → Badges) and the card; part 3, your own.
// The suite puts the built-ins' words and switches and each server's number back as they were.
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { strFromU8, unzipSync } from 'fflate'
import { BASE, ORIGIN, REPO, check, finish, cleanupLeftovers, signUp, deleteAccount, http, query, setRank, connect, sleep, joinByInvite } from './helpers.mjs'

const P = 'it-badges'
await cleanupLeftovers(P)
const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const users = [], sockets = [], servers = []
const tag = crypto.randomBytes(3).toString('hex')
const until = async (test, ms = 5000) => { for (let t = 0; t < ms; t += 50) { const v = await test(); if (v) return v; await sleep(50) } return null }
const before = await query(`select builtin, description, enabled from badges where builtin is not null order by builtin`)
const [{ server_badge_limit: limitBefore }] = await query(`select server_badge_limit from instance_settings where id = 1`)

/** A multipart POST or PUT of one file with some fields */
async function upload(user, method, url, bytes, name, type, fields = {}) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  form.append('file', new Blob([bytes], { type }), name)
  const res = await fetch(`${BASE}${url}`, { method, body: form, headers: { cookie: user.cookie, origin: ORIGIN } })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const png = (color = '#3d4f9a', size = 240) => sharp({ create: { width: size, height: size, channels: 3, background: color } }).png().toBuffer()
const I = '/api/instance/badges'
const auditOf = (badgeId, action) => query(`select target_user_id, category, details from audit_log where action = $2 and details->>'badgeId' = $1 order by created_at`, [badgeId, action])
const rowOf = async (who, id) => (await http(who.cookie, 'GET', `/api/instance/users/${id}`)).json?.user?.badges

try {
  const A = await signUp(P, 'ada', 'Ada Admin'), A2 = await signUp(P, 'abe', 'Abe Admin'), C = await signUp(P, 'cleo', 'Cleo Creator')
  const H = await signUp(P, 'hal', 'Hal Host'), V = await signUp(P, 'vi', 'Vi Viewer', { host: false })
  const U1 = await signUp(P, 'u1', 'Uma One', { host: false }), U2 = await signUp(P, 'u2', 'Ugo Two', { host: false }), U3 = await signUp(P, 'u3', 'Una Three', { host: false })
  const Bot = await signUp(P, 'bot', 'Botty', { host: false }), Demo = await signUp(P, 'demo', 'Demi Demo', { host: false })
  users.push(A, A2, C, H, V, U1, U2, U3, Bot, Demo)
  await setRank(A.id, 'admin')
  await setRank(A2.id, 'admin')
  await query(`update "user" set role = 'creator', instance_role_id = null where id = $1`, [C.id])
  // An instance role that opens one page of Instance admin (the audit log) and nothing about people
  const viewer = (await http(A.cookie, 'POST', '/api/instance/roles', { name: `Log reader ${tag}`, permissions: 1 << 11 })).json.role
  await query(`update "user" set instance_role_id = $2 where id = $1`, [V.id, viewer.id])

  // ------------------------------------------------------------ the list and who reads it
  const list = await http(A.cookie, 'GET', I)
  check('the built-in four are seeded, first and in order, the two automatic ones marked', [200, ['founder', 'bug_hunter', 'staff', 'years'], ['Founder', 'Bug hunter', 'Staff', 'Years here'], [false, false, true, true]],
    [list.status, list.json.badges.slice(0, 4).map((b) => b.builtin), list.json.badges.slice(0, 4).map((b) => b.name), list.json.badges.slice(0, 4).map((b) => b.automatic)])
  check('…with their look from the set, and the limits (50 here, the servers\' number)', [['seedling', 'ochre'], ['bug', 'pine'], ['lanyard', 'iris'], [null, 'ocean'], 50, limitBefore],
    [...list.json.badges.slice(0, 4).map((b) => [b.icon, b.colour]), list.json.limit, list.json.serverLimit])
  const ids = Object.fromEntries(list.json.badges.slice(0, 4).map((b) => [b.builtin, b.id]))
  check('any instance admin reads it (a role that opens only the audit log)', 200, (await http(V.cookie, 'GET', I)).status)
  check('…not a Host, nor someone signed out', [403, 401], [(await http(H.cookie, 'GET', I)).status, (await http(null, 'GET', I)).status])
  check('changing it takes Manage users', [403, 403, 403], [
    (await http(V.cookie, 'POST', I, { name: 'Nope', icon: 'star', colour: 'plum' })).status,
    (await http(V.cookie, 'PATCH', `${I}/${ids.founder}`, { enabled: false })).status,
    (await http(V.cookie, 'PUT', `${I}/settings`, { serverLimit: 3 })).status])

  // ------------------------------------------------------------ making one
  check('an icon that isn\'t in the set, a colour that isn\'t an accent', [400, 400], [
    (await http(A.cookie, 'POST', I, { name: `Helper ${tag}`, icon: 'unicorn', colour: 'plum' })).status,
    (await http(A.cookie, 'POST', I, { name: `Helper ${tag}`, icon: 'star', colour: 'red' })).status])
  check('a name over 32 characters, a description over 100, no name', [400, 400, 400], [
    (await http(A.cookie, 'POST', I, { name: 'x'.repeat(33), icon: 'star', colour: 'plum' })).status,
    (await http(A.cookie, 'POST', I, { name: `Helper ${tag}`, description: 'y'.repeat(101), icon: 'star', colour: 'plum' })).status,
    (await http(A.cookie, 'POST', I, { name: '  ', icon: 'star', colour: 'plum' })).status])
  const made = await http(A.cookie, 'POST', I, { name: `Mentor ${tag}`, description: 'Helps new deployers find their feet.', icon: 'bulb', colour: 'pine' })
  check('made with an icon and a colour', [201, `Mentor ${tag}`, 'bulb', 'pine', null, false, 0], [made.status, made.json?.badge?.name, made.json?.badge?.icon, made.json?.badge?.colour, made.json?.badge?.picture, made.json?.badge?.automatic, made.json?.badge?.holders])
  const mentor = made.json.badge
  check('the same name in another case is taken', [409, 'Taken'], await http(A.cookie, 'POST', I, { name: `MENTOR ${tag}`, icon: 'star', colour: 'plum' }).then((r) => [r.status, r.json?.error]))
  check('…and a built-in\'s name, in any case', [409, 409], [(await http(A.cookie, 'POST', I, { name: 'founder', icon: 'star', colour: 'plum' })).status, (await http(A.cookie, 'POST', I, { name: ' Years Here ', icon: 'star', colour: 'plum' })).status])
  check('…or one that reads as it ("Founder.", "S t a f f", full-width letters)', [409, 409, 409], [
    (await http(A.cookie, 'POST', I, { name: 'Founder.', icon: 'star', colour: 'plum' })).status,
    (await http(A.cookie, 'POST', I, { name: 'S t a f f', icon: 'star', colour: 'plum' })).status,
    (await http(A.cookie, 'POST', I, { name: 'ＢＵＧ ＨＵＮＴＥＲ', icon: 'star', colour: 'plum' })).status])
  check('a name or description with invisible characters (zero-width, bidi) is refused', [400, 400, 400], [
    (await http(A.cookie, 'POST', I, { name: 'Sta\u200bff', icon: 'star', colour: 'plum' })).status,
    (await http(A.cookie, 'POST', I, { name: 'Help\u202eer', icon: 'star', colour: 'plum' })).status,
    (await http(A.cookie, 'POST', I, { name: `Plain ${tag}`, description: 'h\ufeffi', icon: 'star', colour: 'plum' })).status])
  check('making one is audited under Badges', [['badges', `Mentor ${tag}`]], (await auditOf(mentor.id, 'badge.make')).map((e) => [e.category, e.details.badge]))

  // A picture: still, round, under badges/
  const gif = await sharp([await png('#ff0000', 120), await png('#0000ff', 120)], { join: { animated: true } }).gif().toBuffer()
  const pic = await upload(A, 'POST', I, gif, 'crest.gif', 'image/gif', { name: `Translator ${tag}`, description: 'Helped translate Slandr.' })
  check('made with a picture (a GIF, kept still), name and description from the form', [201, `Translator ${tag}`, 'Helped translate Slandr.', null, true],
    [pic.status, pic.json?.badge?.name, pic.json?.badge?.description, pic.json?.badge?.icon, /^\/media\/badges\/instance\/[a-f0-9]{32}\.webp$/.test(pic.json?.badge?.picture ?? '')])
  const translator = pic.json.badge
  const served = await fetch(`${BASE}${translator.picture}`)
  const meta = await sharp(Buffer.from(await served.arrayBuffer()), { animated: true }).metadata()
  check('…served as a still 160 px WebP with see-through corners', [200, 'image/webp', 'webp', 1, 160, true], [served.status, served.headers.get('content-type'), meta.format, meta.pages ?? 1, meta.width, meta.hasAlpha])
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="4"/></svg>')
  check('an SVG is refused', 400, (await upload(A, 'POST', I, svg, 'x.svg', 'image/svg+xml', { name: `Svg ${tag}` })).status)
  check('a picture over 1 MB is refused', 413, (await upload(A, 'POST', I, crypto.randomBytes((1 << 20) + 4096), 'big.png', 'image/png', { name: `Big ${tag}` })).status)
  check('a picture with a taken name is refused before it\'s kept', 409, (await upload(A, 'POST', I, await png(), 'p.png', 'image/png', { name: `mentor ${tag}` })).status)
  // A new picture in place of an icon, and an icon back in place of the picture (its file goes)
  const swapped = await upload(A, 'PUT', `${I}/${mentor.id}/picture`, await png('#2f6f5e'), 'mentor.png', 'image/png')
  check('a new picture in place of the icon', [200, null, null, true], [swapped.status, swapped.json?.badge?.icon, swapped.json?.badge?.colour, !!swapped.json?.badge?.picture])
  const back = await http(A.cookie, 'PATCH', `${I}/${mentor.id}`, { icon: 'bulb', colour: 'pine' })
  check('…and the icon back: the picture is put away, its file removed', [200, 'bulb', null, 404], [back.status, back.json?.badge?.icon, back.json?.badge?.picture, (await fetch(`${BASE}${swapped.json.badge.picture}`)).status])
  check('an icon without its colour, from a picture, is refused', 400, (await http(A.cookie, 'PATCH', `${I}/${translator.id}`, { icon: 'globe' })).status)

  // The limit: 50 made for the instance
  const [{ n: madeNow }] = await query(`select count(*)::int n from badges where server_id is null and builtin is null`)
  const fill = Math.max(0, 50 - madeNow)
  for (let i = 0; i < fill; i++) await query(`insert into badges (name, icon, colour, created_by) values ($1, 'star', 'plum', $2)`, [`Fill ${tag} ${i}`, A.id])
  const full = await http(A.cookie, 'POST', I, { name: `One more ${tag}`, icon: 'star', colour: 'plum' })
  check('at 50, making another is refused, saying how many', [409, 'BADGE_LIMIT', true], [full.status, full.json?.code, /has 50 of 50 badges\. Delete one to make another\./.test(full.json?.message ?? '')])
  // Made at the same moment, one short of the limit: the list's lock lets exactly one through
  await query(`delete from badges where id = (select id from badges where name like $1 limit 1)`, [`Fill ${tag} %`])
  const race = await Promise.all([0, 1, 2, 3, 4].map((i) => http(A.cookie, 'POST', I, { name: `Race ${tag} ${i}`, icon: 'star', colour: 'plum' })))
  check('…five made at once, one place left: one made, four refused, still 50', [[201], 4, 50],
    [race.filter((r) => r.status === 201).map((r) => r.status), race.filter((r) => r.json?.code === 'BADGE_LIMIT').length, (await query(`select count(*)::int n from badges where server_id is null and builtin is null`))[0].n])
  await query(`delete from badges where name like $1 or name like $2`, [`Fill ${tag} %`, `Race ${tag} %`])

  // ------------------------------------------------------------ giving
  const s1 = await connect(U1)
  sockets.push(s1)
  const heard = []
  s1.on('badges:changed', (p) => heard.push(p))
  const give = await http(A.cookie, 'POST', `${I}/${mentor.id}/give`, { userIds: [A.id, U1.id, U2.id, U3.id] })
  check('given to four at once, yourself among them', [200, [A.id, U1.id, U2.id, U3.id].sort(), []], [give.status, [...give.json.given].sort(), give.json.already])
  check('…one audit entry for each person, under Badges', [A.id, U1.id, U2.id, U3.id].sort(), (await auditOf(mentor.id, 'badge.give')).filter((e) => e.category === 'badges').map((e) => e.target_user_id).sort())
  check('given again: nothing new, each already holds it', [[], 1], await http(A.cookie, 'POST', `${I}/${mentor.id}/give`, { userIds: [U1.id] }).then((r) => [r.json.given, r.json.already.length]))
  const told = await until(() => heard.find((p) => p.userIds?.includes(U1.id)))
  check('the person is told on the socket, with ids only', [['serverId', 'userIds'], null, true], [Object.keys(told ?? {}).sort(), told?.serverId, (told?.userIds ?? []).every((id) => typeof id === 'string' && !id.includes(' '))])
  check('the badge\'s page lists them, newest first, with who gave it', [4, 'Ada Admin', true], await http(A.cookie, 'GET', `${I}/${mentor.id}`).then((r) => [r.json.holders.length, r.json.holders[0]?.givenBy?.name, r.json.holders.every((h) => h.email?.endsWith('@test.local'))]))
  check('someone with no account here: 404', 404, (await http(A.cookie, 'POST', `${I}/${mentor.id}/give`, { userIds: ['no-such-person'] })).status)
  check('an automatic one can\'t be given', [400, 'AUTOMATIC'], await http(A.cookie, 'POST', `${I}/${ids.staff}/give`, { userIds: [U1.id] }).then((r) => [r.status, r.json?.code]))

  // The rank rule: people below you, and yourself
  check('an Admin gives nothing to another Admin', 403, (await http(A2.cookie, 'POST', `${I}/${mentor.id}/give`, { userIds: [A.id] })).status)
  check('…and takes nothing from one, saying take', [403, true], await http(A2.cookie, 'POST', `${I}/${mentor.id}/take`, { userIds: [A.id] }).then((r) => [r.status, /take badges from/.test(r.json?.message ?? '')]))
  check('…nor to the Creator', 403, (await http(A.cookie, 'POST', `${I}/${ids.founder}/give`, { userIds: [C.id] })).status)
  check('…and a mix is refused whole, naming who', [403, [C.id]], await http(A.cookie, 'POST', `${I}/${ids.founder}/give`, { userIds: [U1.id, C.id] }).then((r) => [r.status, r.json?.userIds]))
  check('the Creator gives to an Admin', [200, [A.id]], await http(C.cookie, 'POST', `${I}/${ids.founder}/give`, { userIds: [A.id] }).then((r) => [r.status, r.json?.given]))
  check('…and to themselves', [200, [C.id]], await http(C.cookie, 'POST', `${I}/${ids.founder}/give`, { userIds: [C.id] }).then((r) => [r.status, r.json?.given]))

  // Bots, webhooks and demo accounts hold none
  await query(`update "user" set is_bot = true where id = $1`, [Bot.id])
  await query(`update "user" set demo_at = now() where id = $1`, [Demo.id])
  check('a bot and a demo account are refused, by name', [400, 'NO_BADGES', [Bot.id, Demo.id].sort()],
    await http(A.cookie, 'POST', `${I}/${mentor.id}/give`, { userIds: [Bot.id, Demo.id] }).then((r) => [r.status, r.json?.code, [...(r.json?.userIds ?? [])].sort()]))
  // A holding from before it became one is kept but left out everywhere; back as a person, it shows again
  await query(`insert into badge_holders (badge_id, user_id, given_by) values ($1, $2, $3)`, [mentor.id, Demo.id, A.id])
  check('…a holding kept from before is left out of the page and the row', [false, [], 4],
    [(await http(A.cookie, 'GET', `${I}/${mentor.id}`)).json.holders.some((h) => h.id === Demo.id), await rowOf(A, Demo.id), (await http(A.cookie, 'GET', I)).json.badges.find((b) => b.id === mentor.id).holders])
  await query(`update "user" set demo_at = null where id = $1`, [Demo.id])
  check('…and shows again once it\'s an ordinary account', true, (await rowOf(A, Demo.id)).some((b) => b.id === mentor.id))
  await query(`update "user" set demo_at = now() where id = $1`, [Demo.id])
  const fromDemo = await http(A.cookie, 'POST', `${I}/${mentor.id}/take`, { userIds: [Demo.id] })
  check('…and can be taken away (only giving is refused)', [200, [Demo.id], 0],
    [fromDemo.status, fromDemo.json?.taken?.map((t) => t.userId), (await query(`select count(*)::int n from badge_holders where badge_id = $1 and user_id = $2`, [mentor.id, Demo.id]))[0].n])

  // ------------------------------------------------------------ taking away, and Undo
  const take = await http(A.cookie, 'POST', `${I}/${mentor.id}/take`, { userIds: [U1.id, U2.id] })
  check('taken at once from two, answering when and by whom each was given', [200, 2, [A.id, A.id], 0],
    [take.status, take.json.taken.length, take.json.taken.map((t) => t.givenById), (await query(`select count(*)::int n from badge_holders where badge_id = $1 and user_id = any($2)`, [mentor.id, [U1.id, U2.id]]))[0].n])
  check('…an audit entry for each, keeping when it was given', [U1.id, U2.id].sort(), (await auditOf(mentor.id, 'badge.take')).filter((e) => e.details.givenAt && e.target_user_id !== Demo.id).map((e) => e.target_user_id).sort())
  const undo = await http(A.cookie, 'POST', `${I}/${mentor.id}/give`, { userIds: [U1.id, U2.id], restore: take.json.taken })
  const after = await query(`select user_id, given_at, given_by from badge_holders where badge_id = $1 and user_id = any($2)`, [mentor.id, [U1.id, U2.id]])
  check('Undo puts each back with its first date and giver', [200, 2, true],
    [undo.status, undo.json.given.length, take.json.taken.every((t) => after.some((a) => a.user_id === t.userId && a.given_at.toISOString() === new Date(t.givenAt).toISOString() && a.given_by === t.givenById))])
  check('…recorded as given back', 2, (await auditOf(mentor.id, 'badge.give')).filter((e) => e.details.restored).length)
  // Undo from someone else, or with a made-up date, is an ordinary give: today, by whoever gave it
  const take2 = await http(A.cookie, 'POST', `${I}/${mentor.id}/take`, { userIds: [U1.id, U2.id] })
  await http(C.cookie, 'POST', `${I}/${mentor.id}/give`, { userIds: [U1.id], restore: take2.json.taken })
  await http(A.cookie, 'POST', `${I}/${mentor.id}/give`, { userIds: [U2.id], restore: take2.json.taken.map((t) => ({ ...t, givenAt: '2020-01-01T00:00:00.000Z' })) })
  const again = await query(`select user_id, given_at, given_by from badge_holders where badge_id = $1 and user_id = any($2)`, [mentor.id, [U1.id, U2.id]])
  const orig = (id) => new Date(take2.json.taken.find((t) => t.userId === id).givenAt).getTime()
  check('…by someone else than who took it: a new date and giver', [C.id, true], [again.find((a) => a.user_id === U1.id)?.given_by, again.find((a) => a.user_id === U1.id)?.given_at.getTime() > orig(U1.id)])
  check('…with a date the log doesn\'t have: a new date', true, again.find((a) => a.user_id === U2.id)?.given_at.getTime() > orig(U2.id))
  // Undo after whoever first gave it deleted their account: put back with its date, given by nobody
  const G = await signUp(P, 'gus', 'Gus Giver')
  await setRank(G.id, 'admin')
  await http(G.cookie, 'POST', `${I}/${translator.id}/give`, { userIds: [U3.id] })
  const take3 = await http(A.cookie, 'POST', `${I}/${translator.id}/take`, { userIds: [U3.id] })
  check('(taken from someone Gus gave it to)', [G.id], take3.json.taken.map((t) => t.givenById))
  await deleteAccount(G)
  const undo3 = await http(A.cookie, 'POST', `${I}/${translator.id}/give`, { userIds: [U3.id], restore: take3.json.taken })
  const [put] = await query(`select given_at, given_by from badge_holders where badge_id = $1 and user_id = $2`, [translator.id, U3.id])
  check('Undo after the giver\'s account was deleted: back with its first date, given by nobody', [200, [U3.id], null, true],
    [undo3.status, undo3.json?.given, put?.given_by, put?.given_at.toISOString() === new Date(take3.json.taken[0].givenAt).toISOString()])
  await http(A.cookie, 'POST', `${I}/${translator.id}/take`, { userIds: [U3.id] })

  // ------------------------------------------------------------ a built-in's words and switch
  check('a built-in keeps its name', 400, (await http(A.cookie, 'PATCH', `${I}/${ids.founder}`, { name: 'First' })).status)
  check('…and its look', 400, (await http(A.cookie, 'PATCH', `${I}/${ids.founder}`, { icon: 'star', colour: 'plum' })).status)
  const worded = await http(A.cookie, 'PATCH', `${I}/${ids.founder}`, { description: 'One of our first testers.' })
  check('its description can be the instance\'s own', [200, 'One of our first testers.', true], [worded.status, worded.json?.badge?.description, worded.json?.badge?.customDescription])
  const reset = await http(A.cookie, 'PATCH', `${I}/${ids.founder}`, { description: null })
  check('…and back to its own words', [false, true], [reset.json?.badge?.customDescription, /^Here before .+ opened: one of its first testers\.$/.test(reset.json?.badge?.description ?? '')])
  check('a built-in can\'t be deleted', 400, (await http(A.cookie, 'DELETE', `${I}/${ids.founder}`)).status)
  check('Founder is in the Admin\'s row', true, (await rowOf(C, A.id)).some((b) => b.id === ids.founder))
  heard.length = 0
  const off = await http(A.cookie, 'PATCH', `${I}/${ids.founder}`, { enabled: false })
  check('switched off: on no row, audited as off', [200, false, false, 1], [off.status, off.json?.badge?.enabled, (await rowOf(C, A.id)).some((b) => b.id === ids.founder), (await auditOf(ids.founder, 'badge.off')).length])
  const listTold = await until(() => heard.find((p) => !p.userIds))
  check('a change to the list is told to everyone, with no names', [['serverId'], null], [Object.keys(listTold ?? {}), listTold?.serverId])
  await http(A.cookie, 'PATCH', `${I}/${ids.founder}`, { enabled: true })
  check('…switched on again', [true, 1], [(await rowOf(C, A.id)).some((b) => b.id === ids.founder), (await auditOf(ids.founder, 'badge.on')).length])

  // ------------------------------------------------------------ automatic: Staff and Years here
  const adaRow = await rowOf(C, A.id)
  check('Staff is the Admin\'s by their role, worked out', true, adaRow.some((b) => b.id === ids.staff))
  check('…and a role that opens one page of Instance admin counts too', true, (await rowOf(A, V.id)).some((b) => b.id === ids.staff))
  check('…not a Host\'s', false, (await rowOf(A, H.id)).some((b) => b.id === ids.staff))
  check('Years here from a year on: none for a new account', false, (await rowOf(A, U3.id)).some((b) => b.id === ids.years))
  await query(`update "user" set created_at = now() - interval '2 years 3 days' where id = $1`, [U3.id])
  check('…2 for an account two years old', 2, (await rowOf(A, U3.id)).find((b) => b.id === ids.years)?.years)
  check('the row\'s order: built in, then the instance\'s by when they were made', [[ids.founder, ids.staff, mentor.id], [ids.years, mentor.id]],
    [(await rowOf(C, A.id)).map((b) => b.id), (await rowOf(A, U3.id)).map((b) => b.id)])
  const counts = (await http(A.cookie, 'GET', I)).json.badges
  check('the list counts who holds each, the automatic ones too', [true, true, 4], [counts.find((b) => b.builtin === 'staff').holders >= 3, counts.find((b) => b.builtin === 'years').holders >= 1, counts.find((b) => b.id === mentor.id).holders])
  check('Years here\'s page lists them with how many years', 2, (await http(A.cookie, 'GET', `${I}/${ids.years}`)).json.holders.find((h) => h.id === U3.id)?.years)

  // ------------------------------------------------------------ how many each server may make
  check('each server\'s number: 0 to 100', [400, 400], [(await http(A.cookie, 'PUT', `${I}/settings`, { serverLimit: -1 })).status, (await http(A.cookie, 'PUT', `${I}/settings`, { serverLimit: 101 })).status])
  const set = await http(A.cookie, 'PUT', `${I}/settings`, { serverLimit: limitBefore + 2 })
  check('set by Manage users, audited', [200, limitBefore + 2, limitBefore + 2], [set.status, set.json?.serverLimit, (await http(A.cookie, 'GET', I)).json.serverLimit])
  check('…as from and to', [[limitBefore, limitBefore + 2]], (await query(`select details from audit_log where action = 'badge.limit' and actor_id = $1`, [A.id])).map((e) => [e.details.from, e.details.to]))
  await http(A.cookie, 'PUT', `${I}/settings`, { serverLimit: limitBefore })

  // ------------------------------------------------------------ the audit log
  const log = await http(V.cookie, 'GET', `/api/instance/audit?category=badges&q=${encodeURIComponent(`Mentor ${tag}`)}`)
  check('the audit log\'s Badges filter finds them by the badge\'s name', [200, true, true], [log.status, log.json.entries.length >= 8, log.json.entries.every((e) => e.category === 'badges')])

  // ------------------------------------------------------------ deleting
  const holdersBefore = (await http(A.cookie, 'GET', `${I}/${translator.id}`)).json.holders.length
  await http(A.cookie, 'POST', `${I}/${translator.id}/give`, { userIds: [U1.id] })
  const del = await http(A.cookie, 'DELETE', `${I}/${translator.id}`)
  check('a made badge is deleted: from those who held it, its picture with it, audited with how many held it', [204, 0, 404, [holdersBefore + 1]],
    [del.status, (await query(`select count(*)::int n from badge_holders where badge_id = $1`, [translator.id]))[0].n, (await fetch(`${BASE}${translator.picture}`)).status,
      (await auditOf(translator.id, 'badge.delete')).map((e) => e.details.holders)])
  check('…and is gone', 404, (await http(A.cookie, 'GET', `${I}/${translator.id}`)).status)
  check('a badge that isn\'t one: 404', [404, 404], [(await http(A.cookie, 'GET', `${I}/not-an-id`)).status, (await http(A.cookie, 'GET', `${I}/${crypto.randomUUID()}`)).status])
  // ============================================================ part 2: a server's badges, and the card
  const made1 = (await http(H.cookie, 'POST', '/api/servers', { name: `Quillmoor ${tag}` })).json
  const serverId = made1.server.id
  servers.push([H, serverId])
  const SB = `/api/servers/${serverId}/badges`
  await joinByInvite(H, serverId, U1, U2, A)
  const officer = (await http(H.cookie, 'POST', `/api/servers/${serverId}/roles`, { name: 'Officer' })).json.role
  await http(H.cookie, 'PATCH', `/api/servers/${serverId}/roles/${officer.id}`, { permissions: 2048 })
  await http(H.cookie, 'PUT', `/api/servers/${serverId}/roles/${officer.id}/members/${U2.id}`)
  check('a server\'s badges take Manage roles: a member without it 403, an outsider 404, signed out 401', [403, 404, 401],
    [(await http(U1.cookie, 'GET', SB)).status, (await http(V.cookie, 'GET', SB)).status, (await http(null, 'GET', SB)).status])
  const sList = await http(U2.cookie, 'GET', SB)
  check('…an Officer with Manage roles reads them: none yet, the instance\'s number', [200, [], limitBefore], [sList.status, sList.json?.badges, sList.json?.limit])
  const varsity = (await http(U2.cookie, 'POST', SB, { name: 'Varsity', description: 'On the varsity roster this season.', icon: 'star', colour: 'violet' })).json?.badge
  check('…and makes one', [serverId, 'Varsity'], [varsity?.serverId, varsity?.name])
  const builtinName = await http(U2.cookie, 'POST', SB, { name: 'STAFF', icon: 'star', colour: 'plum' })
  check('a built-in badge\'s name is refused, in any case, saying whose', [409, 'BUILTIN_NAME', true], [builtinName.status, builtinName.json?.code, /^Staff is one of .+’s own badges\. Pick another name\.$/.test(builtinName.json?.message ?? '')])
  // Read as it looks (0.9.20, the owner's title's second read): an invisible filler is refused as such; another
  // alphabet's letters, digits for letters, a plural or a number after it read as the built-in name (a name that holds it
  // among other words is its own: the shared unit test, so this server's count stays as the checks below expect)
  check('an invisible character in a badge\'s name is refused (“Staffㅤ” with a Hangul filler passed before)', 400, (await http(U2.cookie, 'POST', SB, { name: 'Staff\u3164', icon: 'star', colour: 'plum' })).status)
  for (const name of ['\u0405taff', 'St4ff', 'Staffs', 'Staff2', 'St\u00E0ff']) {
    check(`a lookalike of a built-in badge's name: ${JSON.stringify(name)}`, [409, 'BUILTIN_NAME'], await http(U2.cookie, 'POST', SB, { name, icon: 'star', colour: 'plum' }).then((r) => [r.status, r.json?.code]))
  }
  check('…the instance\'s own made badges\' names are a server\'s to use', 201, (await http(U2.cookie, 'POST', SB, { name: `Mentor ${tag}`, icon: 'bulb', colour: 'moss' })).status)
  await http(H.cookie, 'POST', `/api/servers/${serverId}/filters`, { name: 'Words', words: ['zonkers'], action: 'refuse' })
  check('a name the server\'s filter catches is refused', [403, 'WORD_FILTER'], await http(U2.cookie, 'POST', SB, { name: 'Zonkers club', icon: 'star', colour: 'plum' }).then((r) => [r.status, r.json?.code]))
  await http(A.cookie, 'PUT', `${I}/settings`, { serverLimit: 2 })
  const sFull = await http(U2.cookie, 'POST', SB, { name: 'Captain', icon: 'crown', colour: 'amber' })
  check('the server\'s number, from Instance admin → Badges: "<server> has 2 of 2 badges"', [409, `Quillmoor ${tag} has 2 of 2 badges. Delete one to make another.`], [sFull.status, sFull.json?.message])
  await http(A.cookie, 'PUT', `${I}/settings`, { serverLimit: limitBefore })
  check('…and made once there\'s room', 201, (await http(U2.cookie, 'POST', SB, { name: 'Captain', icon: 'crown', colour: 'amber' })).status)
  check('a name that reads as a built-in one is refused too ("Staff.", "S t a f f", "Founder!")', [409, 409, 409], await Promise.all(['Staff.', 'S t a f f', 'Founder!'].map((name) =>
    http(U2.cookie, 'POST', SB, { name, icon: 'star', colour: 'plum' }).then((r) => r.status))))
  const look = await http(U2.cookie, 'POST', SB, { name: 'Crew', icon: 'lanyard', colour: 'iris' })
  check('a built-in one\'s icon in its own colour (Staff\'s lanyard in Iris) is refused', [409, 'BUILTIN_LOOK'], [look.status, look.json?.code])
  check('…Founder\'s seedling in Ochre, Bug hunter\'s bug in Pine too', [409, 409], [
    (await http(U2.cookie, 'POST', SB, { name: 'Sprout', icon: 'seedling', colour: 'ochre' })).status, (await http(U2.cookie, 'POST', SB, { name: 'Beetle', icon: 'bug', colour: 'pine' })).status])
  const crew = await http(U2.cookie, 'POST', SB, { name: 'Crew', icon: 'lanyard', colour: 'plum' })
  check('…the same icon in another colour is fine', 201, crew.status)
  check('…and a badge can\'t be changed into one', [409, 'BUILTIN_LOOK'], await http(U2.cookie, 'PATCH', `${SB}/${crew.json.badge.id}`, { colour: 'iris' }).then((r) => [r.status, r.json?.code]))
  check('a description the server\'s filter catches is refused, making one or changing it', [[403, 'WORD_FILTER'], [403, 'WORD_FILTER'], 'On the varsity roster this season.'], [
    await http(U2.cookie, 'POST', SB, { name: 'Clean', description: 'zonkers forever', icon: 'star', colour: 'plum' }).then((r) => [r.status, r.json?.code]),
    await http(U2.cookie, 'PATCH', `${SB}/${varsity.id}`, { description: 'All zonkers' }).then((r) => [r.status, r.json?.code]),
    (await query(`select description from badges where id = $1`, [varsity.id]))[0].description])
  await http(U2.cookie, 'DELETE', `${SB}/${crew.json.badge.id}`)

  // Giving: any member, yourself too; never someone outside
  heard.length = 0
  const sGive = await http(U2.cookie, 'POST', `${SB}/${varsity.id}/give`, { userIds: [U1.id, U2.id] })
  check('given to a member and to yourself', [200, [U1.id, U2.id].sort()], [sGive.status, [...sGive.json.given].sort()])
  // (the give's own word, the one naming who: the Delete just above tells the room its list changed, and that word can
  // still be on its way when the give is answered)
  const sTold = await until(() => heard.find((p) => p.serverId === serverId && p.userIds))
  check('…told to the server\'s room, with ids only', [['serverId', 'userIds'], [U1.id, U2.id].sort()], [Object.keys(sTold ?? {}).sort(), [...(sTold?.userIds ?? [])].sort()])
  check('…audited in the server\'s name under Badges', [['badges', `Quillmoor ${tag}`]], (await auditOf(varsity.id, 'badge.give')).filter((e) => e.target_user_id === U1.id).map((e) => [e.category, e.details.server]))
  check('someone outside the server: 404', 404, (await http(U2.cookie, 'POST', `${SB}/${varsity.id}/give`, { userIds: [V.id] })).status)
  check('a member without Manage roles gives nothing', 403, (await http(U1.cookie, 'POST', `${SB}/${varsity.id}/give`, { userIds: [U1.id] })).status)

  // The card: the instance's, then the server's; another server's never
  await http(A.cookie, 'POST', `${I}/${ids.bug_hunter}/give`, { userIds: [U2.id] })
  const cardOf = async (who, server, id) => (await http(who.cookie, 'GET', `/api/servers/${server}/badges/members/${id}`)).json?.badges
  check('a card in the server: built in, the instance\'s, then the server\'s', ['Bug hunter', `Mentor ${tag}`, 'Varsity'], (await cardOf(A, serverId, U2.id)).map((b) => b.name))
  const one = (await cardOf(U1, serverId, U2.id)).find((b) => b.name === 'Varsity')
  check('…each with where it\'s from, when and by whom', [serverId, true, U2.id, 'Ugo Two'], [one?.serverId, !!one?.givenAt, one?.givenBy?.id, one?.givenBy?.name])
  const made2 = (await http(H.cookie, 'POST', '/api/servers', { name: `Other club ${tag}` })).json
  servers.push([H, made2.server.id])
  await joinByInvite(H, made2.server.id, U2)
  const alumniPic = await upload(H, 'POST', `/api/servers/${made2.server.id}/badges`, await png('#8a4b2d'), 'alumni.png', 'image/png', { name: 'Alumni' })
  await http(H.cookie, 'POST', `/api/servers/${made2.server.id}/badges/${alumniPic.json.badge.id}/give`, { userIds: [U2.id] })
  check('another server\'s badge stays there', [false, true], [(await cardOf(A, serverId, U2.id)).some((b) => b.name === 'Alumni'), (await cardOf(H, made2.server.id, U2.id)).some((b) => b.name === 'Alumni')])
  check('…and that server\'s card leaves this one\'s out', false, (await cardOf(H, made2.server.id, U2.id)).some((b) => b.name === 'Varsity'))
  check('a card for someone not in the server: 404; asked from outside it: 404', [404, 404], [(await http(A.cookie, 'GET', `${SB}/members/${V.id}`)).status, (await http(V.cookie, 'GET', `${SB}/members/${U2.id}`)).status])
  await query(`update "user" set deactivated_at = now() where id = $1`, [U2.id])
  check('a deactivated account\'s badges: 404 on the card in a server and outside one alike', [404, 404], [(await http(A.cookie, 'GET', `${SB}/members/${U2.id}`)).status, (await http(A.cookie, 'GET', `/api/users/${U2.id}/badges`)).status])
  await query(`update "user" set deactivated_at = null where id = $1`, [U2.id])
  // A holding's server is its badge's, whatever is written (the database copies it)
  const captain = (await http(U2.cookie, 'GET', SB)).json.badges.find((b) => b.name === 'Captain')
  await query(`insert into badge_holders (badge_id, user_id, server_id) values ($1, $2, null)`, [captain.id, U2.id])
  check('a holding written with no server, or another, takes its badge\'s', [serverId, true], [(await query(`select server_id from badge_holders where badge_id = $1 and user_id = $2`, [captain.id, U2.id]))[0]?.server_id,
    await query(`update badge_holders set server_id = $3 where badge_id = $1 and user_id = $2 returning server_id`, [captain.id, U2.id, made2.server.id]).then((r) => r[0]?.server_id === serverId).catch(() => false)])
  await query(`delete from badge_holders where badge_id = $1 and user_id = $2`, [captain.id, U2.id])
  const theirs = await http(A.cookie, 'GET', `/api/users/${U2.id}/badges`)
  check('outside a server, a card has the instance\'s only', [200, ['Bug hunter', `Mentor ${tag}`]], [theirs.status, theirs.json?.badges?.map((b) => b.name)])
  check('…for someone you share nothing with: 404; signed out: 401', [404, 401], [(await http(C.cookie, 'GET', `/api/users/${U2.id}/badges`)).status, (await http(null, 'GET', `/api/users/${U2.id}/badges`)).status])
  check('…and your own', 200, (await http(V.cookie, 'GET', `/api/users/${V.id}/badges`)).status)
  check('GET /api/users/:id keeps its fields (no badges there)', ['banner', 'bannerColor', 'bannerDesign', 'bio', 'bot', 'customStatus', 'demo', 'id', 'image', 'name'], Object.keys((await http(A.cookie, 'GET', `/api/users/${U2.id}`)).json.user).sort())

  // Leaving, a kick and a ban each take the server's badges; coming back starts with none
  const holds = async (id) => (await query(`select count(*)::int n from badge_holders where badge_id = $1 and user_id = $2`, [varsity.id, id]))[0].n
  await http(U1.cookie, 'DELETE', `/api/servers/${serverId}/leave`)
  check('leaving drops the server\'s badges', 0, await holds(U1.id))
  check('…not the instance\'s', true, (await rowOf(A, U1.id)).some((b) => b.id === mentor.id))
  await joinByInvite(H, serverId, U1)
  check('…and rejoining has none', [], (await cardOf(A, serverId, U1.id)).filter((b) => b.serverId === serverId))
  await http(U2.cookie, 'POST', `${SB}/${varsity.id}/give`, { userIds: [U1.id] })
  await http(H.cookie, 'DELETE', `/api/servers/${serverId}/members/${U1.id}`)
  check('a kick drops them', 0, await holds(U1.id))
  await joinByInvite(H, serverId, U1)
  await http(U2.cookie, 'POST', `${SB}/${varsity.id}/give`, { userIds: [U1.id] })
  check('(given again)', 1, await holds(U1.id))
  await http(H.cookie, 'PUT', `/api/servers/${serverId}/bans/${U1.id}`, {})
  check('a ban drops them', 0, await holds(U1.id))
  // Deleting a server takes its badges and their pictures
  await http(H.cookie, 'DELETE', `/api/servers/${made2.server.id}`)
  servers.splice(servers.findIndex(([, id]) => id === made2.server.id), 1)
  check('a deleted server\'s badges go, their pictures too', [0, 404], [(await query(`select count(*)::int n from badges where server_id = $1`, [made2.server.id]))[0].n, (await fetch(`${BASE}${alumniPic.json.badge.picture}`)).status])
  // ============================================================ part 3: your own
  const M = '/api/users/me/badges'
  const mine = await http(U2.cookie, 'GET', M)
  check('your badges, the instance\'s', [200, ['Bug hunter', `Mentor ${tag}`], [false, false]], [mine.status, mine.json.badges.map((b) => b.name), mine.json.badges.map((b) => b.hidden)])
  check('…and a server\'s you\'re in after them', ['Bug hunter', `Mentor ${tag}`, 'Varsity'], (await http(U2.cookie, 'GET', `${M}?server=${serverId}`)).json.badges.map((b) => b.name))
  check('…not a server you\'re not in', [404, 404], [(await http(V.cookie, 'GET', `${M}?server=${serverId}`)).status, (await http(V.cookie, 'GET', `${M}?server=nope`)).status])
  // Hiding one
  heard.length = 0
  const hide = await http(U2.cookie, 'PUT', `${M}/${mentor.id}/hidden`, { hidden: true })
  check('hidden from your card', [200, true], [hide.status, hide.json?.hidden])
  check('…your list still has it, marked', true, (await http(U2.cookie, 'GET', M)).json.badges.find((b) => b.id === mentor.id)?.hidden)
  check('…no card shows it, in a server or out', [false, false], [(await http(A.cookie, 'GET', `/api/users/${U2.id}/badges`)).json.badges.some((b) => b.id === mentor.id), (await cardOf(A, serverId, U2.id)).some((b) => b.id === mentor.id)])
  check('…Instance admin → Users still lists it, marked hidden', { id: mentor.id, hidden: true }, (await rowOf(A, U2.id)).find((b) => b.id === mentor.id))
  await http(U2.cookie, 'PUT', `${M}/${mentor.id}/hidden`, { hidden: false })
  check('…and shown again', true, (await http(A.cookie, 'GET', `/api/users/${U2.id}/badges`)).json.badges.some((b) => b.id === mentor.id))
  await http(U2.cookie, 'PUT', `${M}/${varsity.id}/hidden`, { hidden: true })
  check('a server\'s badge hidden leaves that server\'s card', false, (await cardOf(A, serverId, U2.id)).some((b) => b.id === varsity.id))
  const managed = await http(H.cookie, 'GET', `${SB}/members/${U2.id}/all`)
  check('…its managers still see it, marked, with the server\'s own only (what Give a badge… ticks)', [200, true, true],
    [managed.status, managed.json?.badges?.find((b) => b.id === varsity.id)?.hidden === true, (managed.json?.badges ?? []).every((b) => b.serverId === serverId)])
  check('…a member without Manage roles may not ask, an outsider 404', [403, 404], [(await http(A.cookie, 'GET', `${SB}/members/${U2.id}/all`)).status, (await http(H.cookie, 'GET', `${SB}/members/${V.id}/all`)).status])
  const staffHide = await http(A.cookie, 'PUT', `${M}/${ids.staff}/hidden`, { hidden: true })
  check('Staff can\'t be hidden while the role is yours', [409, 'STAFF_SHOWN', true], [staffHide.status, staffHide.json?.code, (await http(A.cookie, 'GET', `/api/users/${A.id}/badges`)).json.badges.some((b) => b.id === ids.staff)])
  check('…Years here can', [200, false, true], [(await http(U3.cookie, 'PUT', `${M}/${ids.years}/hidden`, { hidden: true })).status,
    (await http(U3.cookie, 'GET', `/api/users/${U3.id}/badges`)).json.badges.some((b) => b.id === ids.years), (await rowOf(A, U3.id)).find((b) => b.id === ids.years)?.hidden])
  check('a badge that isn\'t yours: 404', [404, 404], [(await http(U1.cookie, 'PUT', `${M}/${ids.bug_hunter}/hidden`, { hidden: true })).status, (await http(U1.cookie, 'PUT', `${M}/not-a-badge/hidden`, { hidden: true })).status])

  // The dashboard's line: news until seen; never for one you gave yourself
  const news = await http(U2.cookie, 'GET', `${M}/news`)
  check('news: what you were given and haven\'t seen, newest first', [200, true, true, false], [news.status, news.json.news.some((n) => n.name === 'Bug hunter'), news.json.news.some((n) => n.name === `Mentor ${tag}`), news.json.news.some((n) => n.name === 'Varsity')])
  check('…saying where it\'s from', true, news.json.news.every((n) => typeof n.from === 'string' && n.from.length > 0 && !('givenBy' in n)))
  // Only what the dashboard showed is marked: one given while the line was up is still news
  const shownIds = news.json.news.filter((n) => n.name !== 'Bug hunter').map((n) => n.id)
  check('seen by ids: only those', [200, ['Bug hunter']], [(await http(U2.cookie, 'POST', `${M}/seen`, { ids: shownIds })).status, (await http(U2.cookie, 'GET', `${M}/news`)).json.news.map((n) => n.name)])
  check('…ids that aren\'t ids: 400', 400, (await http(U2.cookie, 'POST', `${M}/seen`, { ids: ['nope'] })).status)
  check('seen, then no news', [200, 0], [(await http(U2.cookie, 'POST', `${M}/seen`)).status, (await http(U2.cookie, 'GET', `${M}/news`)).json.news.length])
  check('a badge you gave yourself is never news', false, (await http(A.cookie, 'GET', `${M}/news`)).json.news.some((n) => n.id === mentor.id))
  check('…one given to you by someone else is', true, (await http(A.cookie, 'GET', `${M}/news`)).json.news.some((n) => n.id === ids.founder))

  // The data download lists them, a switched-off one marked
  await http(A.cookie, 'PATCH', `${I}/${ids.bug_hunter}`, { enabled: false })
  check('asking for your data', 202, (await http(U2.cookie, 'POST', '/api/users/me/export')).status)
  let ready = 'making'
  for (let i = 0; i < 60 && ready === 'making'; i++) { await sleep(500); ready = (await http(U2.cookie, 'GET', '/api/users/me/export')).json.export.status }
  const zip = await fetch(`${BASE}/api/users/me/export/download`, { headers: { Cookie: U2.cookie, Origin: ORIGIN } })
  const profile = JSON.parse(strFromU8(unzipSync(new Uint8Array(await zip.arrayBuffer()))['profile.json']))
  const byName = Object.fromEntries((profile.badges ?? []).map((b) => [b.name, b]))
  check('profile.json lists your badges: where from, given when and by whom, the hidden ones marked', ['ready', 'Ada Admin', `Quillmoor ${tag}`, 'Ugo Two', true, true],
    [ready, byName['Bug hunter']?.givenBy, byName.Varsity?.from, byName.Varsity?.givenBy, byName.Varsity?.hiddenFromYourCard, !!byName[`Mentor ${tag}`]?.givenAt])
  check('…a switched-off one too, marked, with its own words', [true, true], [byName['Bug hunter']?.switchedOff, /fixed\.$/.test(byName['Bug hunter']?.description ?? '')])
  await http(A.cookie, 'PATCH', `${I}/${ids.bug_hunter}`, { enabled: true })
  // A server's badge you hid starts shown again once the membership ends and it's given back
  check('(Varsity hidden)', 1, (await query(`select count(*)::int n from badge_hidden where user_id = $1 and badge_id = $2`, [U2.id, varsity.id]))[0].n)
  await http(U2.cookie, 'DELETE', `/api/servers/${serverId}/leave`)
  check('leaving takes the hidden mark with the badge', 0, (await query(`select count(*)::int n from badge_hidden where user_id = $1 and badge_id = $2`, [U2.id, varsity.id]))[0].n)
  await joinByInvite(H, serverId, U2)
  await http(H.cookie, 'POST', `${SB}/${varsity.id}/give`, { userIds: [U2.id] })
  check('…so given back, it\'s on the card again', true, (await cardOf(A, serverId, U2.id)).some((b) => b.id === varsity.id))
} finally {
  for (const s of sockets) s.disconnect()
  await query(`delete from badges where server_id is null and builtin is null and (name like $1 or created_by = any($2))`, [`% ${tag}%`, users.map((u) => u.id)])
  for (const b of before) await query(`update badges set description = $2, enabled = $3 where builtin = $1`, [b.builtin, b.description, b.enabled])
  await query(`update instance_settings set server_badge_limit = $1 where id = 1`, [limitBefore])
  await query(`delete from audit_log where details->>'badge' like $1 or (action = 'badge.limit' and actor_id = any($2))`, [`% ${tag}`, users.map((u) => u.id)])
  for (const [owner, id] of servers) await http(owner.cookie, 'DELETE', `/api/servers/${id}`)
  await query(`delete from instance_roles where name = $1`, [`Log reader ${tag}`])
  for (const u of users) await deleteAccount(u)
}
await finish()
