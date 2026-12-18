// 0.9.11: scheduled events. One-off events in a stage, a voice channel or a
// place; Interested, and being told when it starts (by the clock, or by
// whoever starts its stage); Create events for your own, Manage events for
// anyone's; an event in a channel you can't see isn't yours to see.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, joinByInvite, connect, query, sleep, seededRole } from './helpers.mjs'

const P = 'it-events'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Events Owner'), M = await signUp(P, 'min', 'Events Jonas'), A = await signUp(P, 'a', 'Events Ines'), B = await signUp(P, 'b', 'Events Bo')
const X = await signUp(P, 'x', 'Events Outsider')
const sockets = []
const inHours = (h) => new Date(Date.now() + h * 3600_000).toISOString()
let serverId

try {
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Events Server' })).json
  serverId = created.server.id
  const base = `/api/servers/${serverId}`, ev = `${base}/events`
  await joinByInvite(O, serverId, M, A, B)
  const roles = (await http(O.cookie, 'GET', `${base}/roles`)).json.roles
  const ministrator = seededRole(roles, 'provost')
  await http(O.cookie, 'PUT', `${base}/roles/${ministrator.id}/members/${M.id}`)
  const planner = (await http(O.cookie, 'POST', `${base}/roles`, { name: 'Planner', permissions: String(2 ** 32) })).json.role
  await http(O.cookie, 'PUT', `${base}/roles/${planner.id}/members/${A.id}`)
  const stage = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'town-hall', type: 'stage' })).json.channel.id
  const voice = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'shop-call', type: 'voice' })).json.channel.id
  const secret = (await http(O.cookie, 'POST', `${base}/channels`, { name: 'board-room', type: 'voice', isPrivate: true })).json.channel.id
  const bs = await connect(B); sockets.push(bs)
  const notices = [], changes = []
  bs.on('user:notice', (n) => notices.push(n)); bs.on('events:changed', (e) => changes.push(e))

  // ------------------------------------------------------------ making one
  check('nothing yet; a member can’t make events', [[], false], (({ events, canCreate }) => [events, canCreate])((await http(B.cookie, 'GET', ev)).json))
  // bit: server CREATE_EVENTS refused
  check('…refused', 403, (await http(B.cookie, 'POST', ev, { name: 'Mine', startsAt: inHours(2), kind: 'place', place: 'Here' })).status)
  const bad = (body) => http(M.cookie, 'POST', ev, { name: 'x', startsAt: inHours(2), ...body }).then((r) => r.status)
  check('it needs somewhere: a place’s words, or a channel of the right kind', [400, 400, 400, 400],
    [await bad({ kind: 'place' }), await bad({ kind: 'stage' }), await bad({ kind: 'stage', channelId: voice }), await bad({ kind: 'voice', channelId: stage })])
  check('…and an end after its start, in the future', [400, 400], [await bad({ kind: 'place', place: 'Here', endsAt: inHours(1) }), await http(M.cookie, 'POST', ev, { name: 'x', startsAt: inHours(-5), kind: 'place', place: 'Here' }).then((r) => r.status)])
  const meeting = await http(M.cookie, 'POST', ev, { name: 'October shop meeting', description: 'The dust collector quote.', startsAt: inHours(3), endsAt: inHours(4), kind: 'stage', channelId: stage })
  check('an event in a stage', [201, 'stage', 'town-hall', 1, true, false, true], (({ status, json: { event: e } }) => [status, e.kind, e.channel?.name, e.interested, e.mine, e.live, e.canEdit])(meeting))
  const meetingId = meeting.json.event.id
  const party = (await http(A.cookie, 'POST', ev, { name: 'Saturday work party', startsAt: inHours(30), kind: 'place', place: 'The shop, 14 Mill Lane' })).json.event
  // bit: server CREATE_EVENTS granted
  check('someone with Create events alone makes one too, in a place', ['place', 'The shop, 14 Mill Lane', null], [party.kind, party.place, party.channel])
  const board = (await http(O.cookie, 'POST', ev, { name: 'Board meeting', startsAt: inHours(5), kind: 'voice', channelId: secret })).json.event
  await sleep(150)
  check('the server hears the list changed', true, changes.length >= 3 && changes.every((c) => c.serverId === serverId))

  // ------------------------------------------------------------ the list, and who sees what
  const list = async (who) => (await http(who.cookie, 'GET', ev)).json.events
  check('soonest first; one in a channel you can’t see isn’t listed', ['October shop meeting', 'Saturday work party'], (await list(B)).map((e) => e.name))
  check('…and is, for those who can', ['October shop meeting', 'Board meeting', 'Saturday work party'], (await list(O)).map((e) => e.name))
  check('…nor opened by its address', [404, 200], [(await http(B.cookie, 'GET', `${ev}/${board.id}`)).status, (await http(O.cookie, 'GET', `${ev}/${board.id}`)).status])
  check('someone outside the server sees none of it', 404, (await http(X.cookie, 'GET', ev)).status)

  // ------------------------------------------------------------ interested
  const interest = (who, id, interested) => http(who.cookie, 'PUT', `${ev}/${id}/interest`, { interested })
  check('marking it Interested', [200, 2, true], (({ status, json: { event: e } }) => [status, e.interested, e.mine])(await interest(B, meetingId, true)))
  check('…twice changes nothing', 2, (await interest(B, meetingId, true)).json.event.interested)
  check('its own view names a few of them', ['Events Bo', 'Events Jonas'], (await http(A.cookie, 'GET', `${ev}/${meetingId}`)).json.event.people.map((p) => p.name).sort())
  check('…and taking it back', [1, false], (({ json: { event: e } }) => [e.interested, e.mine])(await interest(B, meetingId, false)))
  await interest(B, meetingId, true); await interest(B, party.id, true)

  // ------------------------------------------------------------ changing and cancelling
  const patch = (who, id, body) => http(who.cookie, 'PATCH', `${ev}/${id}`, body)
  check('a member can’t change one', 403, (await patch(B, meetingId, { name: 'Mine' })).status)
  // bit: server MANAGE_EVENTS refused
  check('Create events doesn’t reach someone else’s', 403, (await patch(A, meetingId, { name: 'Mine' })).status)
  check('…but does your own', [200, 'Saturday work party, with pizza'], (({ status, json }) => [status, json?.event?.name])(await patch(A, party.id, { name: 'Saturday work party, with pizza' })))
  // bit: server MANAGE_EVENTS granted
  check('Manage events changes anyone’s', [200, 'Bring gloves.'], (({ status, json }) => [status, json?.event?.description])(await patch(M, party.id, { description: 'Bring gloves.' })))
  check('it can move to a voice channel, and not to one that isn’t', [200, 400], [(await patch(A, party.id, { kind: 'voice', channelId: voice })).status, (await patch(A, party.id, { kind: 'voice', channelId: stage })).status])
  // Ended events (0.9.19): listed only with ?include=past, for Manage events (the seed tool moves its own on)
  await query(`update server_events set starts_at = now() - interval '3 days', ends_at = now() - interval '3 days' + interval '1 hour' where id = $1`, [party.id])
  check('an event that ended days ago drops off the list', false, (await list(O)).some((e) => e.id === party.id))
  check('?include=past lists it, for Manage events', [200, true], await http(M.cookie, 'GET', `${ev}?include=past`).then((r) => [r.status, r.json.events.some((e) => e.id === party.id)]))
  check('…and not for someone without it', 403, (await http(A.cookie, 'GET', `${ev}?include=past`)).status)
  check('…and moving it ahead brings it back', [200, true], [(await patch(M, party.id, { startsAt: inHours(30), endsAt: inHours(32) })).status, (await list(O)).some((e) => e.id === party.id)])
  check('cancelling is the same rule', [403, 204], [(await http(B.cookie, 'DELETE', `${ev}/${party.id}`)).status, (await http(A.cookie, 'DELETE', `${ev}/${party.id}`)).status])

  // ------------------------------------------------------------ starting its stage tells the people interested
  const enabled = (await http(O.cookie, 'GET', `${base}/voice`)).json.enabled
  if (enabled) {
    check('a stage can’t be started as an event that isn’t in it', 400, (await http(M.cookie, 'POST', `${base}/channels/${stage}/stage`, { topic: 'x', eventId: board.id })).status)
    const started = await http(M.cookie, 'POST', `${base}/channels/${stage}/stage`, { topic: 'October shop meeting', eventId: meetingId })
    check('started as its event', [201, meetingId], [started.status, started.json?.stage?.eventId])
    await sleep(300)
    check('the people interested are told, once, and not whoever started it', [1, true, 'event'], [notices.length, /October shop meeting is starting in town-hall/.test(notices[0]?.text ?? ''), notices[0]?.kind])
    check('…not twice', 1, ((await query(`select count(*)::int as n from user_notices where user_id = $1 and kind = 'event'`, [B.id]))[0].n))
    check('the event is live while its stage is', true, (await list(B)).find((e) => e.id === meetingId).live)
    await http(M.cookie, 'DELETE', `${base}/channels/${stage}/stage`)
    check('ending the stage: still listed (for a day), no longer live', [true, false], (({ endsAt, live }) => [!!endsAt, live])((await list(B)).find((e) => e.id === meetingId)))
  }

  // ------------------------------------------------------------ the clock
  const soon = (await http(M.cookie, 'POST', ev, { name: 'Bench build night', startsAt: inHours(1), kind: 'voice', channelId: voice })).json.event
  await interest(B, soon.id, true)
  // Its time comes (the sweep runs each half minute; the test moves the clock instead of waiting an hour).
  await query(`update server_events set starts_at = now() - interval '2 seconds' where id = $1`, [soon.id])
  const before = notices.length
  for (let i = 0; i < 40 && notices.length === before; i++) await sleep(1000)
  check('when an event’s time comes, the people interested are told', [before + 1, true], [notices.length, /Bench build night is starting in shop-call/.test(notices.at(-1)?.text ?? '')])
  check('…and it’s live by the clock', true, (await list(B)).find((e) => e.id === soon.id)?.live)
  await query(`update server_events set starts_at = now() - interval '30 hours', ends_at = now() - interval '29 hours' where id = $1`, [soon.id])
  check('a day after it ended, it’s off the list', false, (await list(B)).some((e) => e.id === soon.id))
  check('the audit log has what was made and cancelled', ['event.cancel', 'event.create'], [...new Set((await query(`select action from audit_log where server_id = $1 and action like 'event.%'`, [serverId])).map((r) => r.action))].sort())
} catch (err) {
  check('the suite ran to the end', 'no error', String(err?.stack ?? err).slice(0, 400))
} finally {
  for (const s of sockets) s.disconnect()
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  for (const u of [O, M, A, B, X]) await deleteAccount(u)
  await finish()
}
