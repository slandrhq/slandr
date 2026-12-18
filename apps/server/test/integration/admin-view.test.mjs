// Instance admin and servers (6.2, 6.3): the Servers list, looking into a
// server read-only or as a moderator (what's posted is marked), exiting and
// expiry, permissions checked on every request, deleting any server, and
// the audit entries. Then (0.9.13) that read-only is read-only: someone whose
// role holds View servers alone tries every route of a server that changes
// something or shows what a plain member isn't shown, and is refused each
// time; what they wrote there earlier isn't theirs to change either; and a
// view ends, live connections included, when its permission or its time does.
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, connect, emit, sleep, setRank, T } from './helpers.mjs'

const P = 'it-aview'
await cleanupLeftovers(P)

await query(`delete from instance_roles where builtin is null and name like $1`, [`${P} %`])

const A = await signUp(P, 'admin', 'Ada Admin'), O = await signUp(P, 'owner', 'Otto Owner'), M = await signUp(P, 'member', 'Mia Member'),
  H = await signUp(P, 'host', 'Hal Host'), V = await signUp(P, 'viewer', 'Vic Viewer'), W = await signUp(P, 'warden', 'Wanda Warden'), N = await signUp(P, 'newcomer', 'Ned Newcomer')
const users = [A, O, M, H, V, W, N]
const sockets = []
let viewers

const VIEW_SERVERS = 1 << 12, MODERATE_SERVERS = 1 << 13
const thumb = encodeURIComponent('👍'), party = encodeURIComponent('🎉')

/** A server with one of everything a route can act on. */
async function hall(owner, member) {
  const created = (await http(owner.cookie, 'POST', '/api/servers', { name: 'Sweep Hall' })).json
  const serverId = created.server.id, general = created.defaultChannelId, base = `/api/servers/${serverId}`
  await joinByInvite(owner, serverId, member)
  // The spam limits aren't what this is about.
  await http(owner.cookie, 'PATCH', `${base}/safety`, { spamLimits: false })
  const channel = async (body) => (await http(owner.cookie, 'POST', `${base}/channels`, body)).json.channel.id
  const secret = await channel({ name: 'back-room', isPrivate: true }), forum = await channel({ name: 'help', type: 'forum' }), pages = await channel({ name: 'handbook', type: 'pages' }),
    voice = await channel({ name: 'lounge', type: 'voice' }), stage = await channel({ name: 'town-hall', type: 'stage' })
  const oS = await connect(owner), mS = await connect(member)
  sockets.push(oS, mS)
  const send = (s, channelId, body) => emit(s, 'message:send', { channelId, nonce: crypto.randomUUID(), ...body })
  const m1 = (await send(mS, general, { content: 'a member speaking' })).messageId
  const m2 = (await send(oS, general, { content: 'the Master speaking, pinned' })).messageId
  const m3 = (await send(oS, general, { content: 'the Master again' })).messageId
  await http(owner.cookie, 'PUT', `${base}/channels/${general}/messages/${m2}/pin`)
  await http(owner.cookie, 'PUT', `/api/messages/${m2}/reactions/${thumb}`)
  await send(oS, general, { content: 'a reply', parentId: m1 })
  const hidden = (await send(oS, secret, { content: 'said in private' })).messageId
  await send(mS, general, { content: '', poll: { question: 'Tea or coffee?', answers: [{ text: 'Tea' }, { text: 'Coffee' }], hours: 24 } })
  const poll = (await http(member.cookie, 'GET', `${base}/channels/${general}/messages`)).json.messages.at(-1).poll
  const tag = (await http(owner.cookie, 'POST', `${base}/channels/${forum}/tags`, { name: 'Tools' })).json.tag.id
  const post = (await send(mS, forum, { title: 'Bandsaw drifts', content: 'It pulls left.' })).messageId
  const page = (await http(owner.cookie, 'POST', `/api/channels/${pages}/pages`, { title: 'House rules', content: 'Be kind.' })).json.page.id
  const role = (await http(owner.cookie, 'POST', `${base}/roles`, { name: 'Helpers' })).json.role.id
  const invite = (await http(owner.cookie, 'POST', `${base}/invites`, {})).json.invite.id
  const webhook = (await http(owner.cookie, 'POST', `${base}/channels/${general}/webhooks`, { name: 'Builds' })).json.webhook.id
  const event = (await http(owner.cookie, 'POST', `${base}/events`, { name: 'Work party', startsAt: new Date(Date.now() + 7_200_000).toISOString(), kind: 'place', place: 'The shop' })).json.event.id
  const filter = (await http(owner.cookie, 'POST', `${base}/filters`, { name: 'Scam talk', words: ['free nitro'], action: 'hold' })).json.filter.id
  const held = (await send(mS, general, { content: 'who wants free nitro' })).held.id
  // Two reports, so that closing one and passing one up are each tried on an open one.
  const report = async (messageId) => {
    await http(member.cookie, 'POST', '/api/reports', { messageId, reason: 'spam' })
    return (await query(`select id from reports where server_id = $1 and message_id = $2`, [serverId, messageId]))[0].id
  }
  return { serverId, base, general, secret, forum, pages, voice, stage, m1, m2, m3, hidden, poll, tag, post, page, role, invite, webhook, event, filter, held,
    toClose: await report(m2), toPassUp: await report(m3), oS, mS, send }
}

/** What stands in a server, to see that nothing in it changed. */
async function standing(serverId) {
  const [row] = await query(`select
    (select row_to_json(s) from (select name, icon_url, locked_down_at, raid_at, new_member_wait_minutes, rules, welcome from servers where id = $1) s) server,
    (select count(*) from server_members where server_id = $1)::int members,
    (select count(*) from server_members where server_id = $1 and timed_out_until is not null)::int timeouts,
    (select count(*) from server_bans where server_id = $1)::int bans,
    (select count(*) from channels where server_id = $1)::int channels,
    (select count(*) from roles where server_id = $1)::int roles,
    (select count(*) from member_roles where server_id = $1)::int "roleHolders",
    (select count(*) from invites where server_id = $1)::int invites,
    (select count(*) from filters where server_id = $1)::int filters,
    (select count(*) from server_events where server_id = $1)::int events,
    (select count(*) from server_event_interest i join server_events e on e.id = i.event_id where e.server_id = $1)::int interested,
    (select count(*) from reports where server_id = $1)::int reports,
    (select count(*) from reports where server_id = $1 and status = 'open' and passed_up_at is null)::int "openReports",
    (select count(*) from held_messages where server_id = $1 and status = 'waiting')::int held,
    (select count(*) from messages m join channels c on c.id = m.channel_id where c.server_id = $1 and m.deleted_at is null)::int messages,
    (select count(*) from messages m join channels c on c.id = m.channel_id where c.server_id = $1 and m.edited_at is not null)::int edited,
    (select count(*) from messages m join channels c on c.id = m.channel_id where c.server_id = $1 and m.pinned_at is not null)::int pins,
    (select count(*) from message_reactions r join messages m on m.id = r.message_id join channels c on c.id = m.channel_id where c.server_id = $1)::int reactions,
    (select count(*) from poll_votes v join polls p on p.id = v.poll_id join messages m on m.id = p.message_id join channels c on c.id = m.channel_id where c.server_id = $1)::int votes,
    (select count(*) from pages p join channels c on c.id = p.channel_id where c.server_id = $1)::int pages,
    (select count(*) from audit_log where server_id = $1 and action <> 'server.admin-view')::int audited`, [serverId])
  return row
}

/**
 * Every route of a server that changes something, or shows what a plain
 * member isn't shown, as someone looking in would try it: [what, method,
 * path, body]. A route added to the server belongs here too.
 */
function everyChange(f, member, voiceOn = true) {
  const b = f.base, ch = `${b}/channels/${f.general}`, msg = `${ch}/messages/${f.m1}`, fo = `${b}/channels/${f.forum}`, pg = `/api/channels/${f.pages}/pages`,
    vo = `${b}/channels/${f.voice}`, st = `${b}/channels/${f.stage}/stage`, none = crypto.randomUUID(), soon = new Date(Date.now() + 7_200_000).toISOString()
  return {
    'keeping it safe': [
      ['lock the server down', 'PATCH', `${b}/safety`, { lockdown: true }],
      ['lift a lockdown', 'PATCH', `${b}/safety`, { lockdown: false }],
      ['put a raid alert away', 'PATCH', `${b}/safety`, { raidAlert: false }],
      ['change the safety settings', 'PATCH', `${b}/safety`, { newMemberWaitMinutes: 10 }],
      ['save the safety settings with nothing in them', 'PATCH', `${b}/safety`, {}],
      ['read the safety settings', 'GET', `${b}/safety`],
      ['read who joined in a raid', 'GET', `${b}/safety/raid`],
      ['read the ready-made filter lists', 'GET', `${b}/filters/lists`],
      ['make a filter', 'POST', `${b}/filters`, { name: 'Mine', words: ['zonk'] }],
      ['change a filter', 'PUT', `${b}/filters/${f.filter}`, { name: 'Scam talk', words: ['free nitro'], action: 'refuse' }],
      ['delete a filter', 'DELETE', `${b}/filters/${f.filter}`],
    ],
    'reports and held messages': [
      ['read the reports', 'GET', `${b}/reports`],
      ['close a report', 'POST', `/api/reports/${f.toClose}/resolve`, { outcome: 'dismissed' }],
      ['pass a report up', 'POST', `/api/reports/${f.toPassUp}/pass-up`],
      ['report a message', 'POST', '/api/reports', { messageId: f.m1, reason: 'spam' }],
      ['report a member', 'POST', '/api/reports', { userId: member.id, serverId: f.serverId, reason: 'spam' }],
      ['post a held message', 'POST', `${b}/held/${f.held}/post`],
      ['refuse a held message', 'POST', `${b}/held/${f.held}/refuse`, {}],
      ['take back someone’s held message', 'DELETE', `/api/held/${f.held}`],
    ],
    'its members': [
      ['time a member out', 'POST', `${b}/members/${member.id}/timeout`, { minutes: 10 }],
      ['lift a timeout', 'DELETE', `${b}/members/${member.id}/timeout`],
      ['remove a member', 'DELETE', `${b}/members/${member.id}`],
      ['ban a member', 'PUT', `${b}/bans/${member.id}`, {}],
      ['change a ban’s length', 'PATCH', `${b}/bans/${member.id}`, { expiresAt: null }],
      ['lift a ban', 'DELETE', `${b}/bans/${member.id}`],
      ['read the bans', 'GET', `${b}/bans`],
      ['read a member’s recent messages, for a cleanup', 'GET', `${b}/members/${member.id}/recent-messages?hours=1`],
      ['delete a member’s recent messages', 'POST', `${b}/members/${member.id}/delete-messages`, { hours: 1 }],
      ['change a member’s nickname', 'PUT', `${b}/profiles/${member.id}`, { nickname: 'Renamed' }],
      ['a nickname of their own', 'PUT', `${b}/profiles/me`, { nickname: 'Looking in' }],
      ['a server profile of their own, with nothing in it', 'PUT', `${b}/profiles/me`, {}],
      ['a server avatar of their own', 'POST', `${b}/profiles/me/avatar`, {}],
      ['a server banner of their own', 'POST', `${b}/profiles/me/banner`, {}],
      ['take off a server avatar of their own', 'DELETE', `${b}/profiles/me/avatar`],
      ['take off a server banner of their own', 'DELETE', `${b}/profiles/me/banner`],
      ['leave the server', 'DELETE', `${b}/leave`],
    ],
    'messages': [
      ['post a message', 'SEND', null, { channelId: f.general, content: 'hello from a view' }],
      ['reply in a thread', 'SEND', null, { channelId: f.general, content: 'a reply from a view', parentId: f.m1 }],
      ['post a poll', 'SEND', null, { channelId: f.general, content: '', poll: { question: 'Yes?', answers: [{ text: 'Yes' }, { text: 'No' }], hours: 24 } }],
      ['edit a message', 'PATCH', msg, { content: 'edited from a view' }],
      ['delete a message', 'DELETE', msg],
      ['pin a message', 'PUT', `${msg}/pin`],
      ['unpin a message', 'DELETE', `${ch}/messages/${f.m2}/pin`],
      ['react to a message', 'PUT', `/api/messages/${f.m1}/reactions/${thumb}`],
      ['add to a reaction that is already there', 'PUT', `/api/messages/${f.m2}/reactions/${thumb}`],
      ['take a reaction off', 'DELETE', `/api/messages/${f.m2}/reactions/${thumb}`],
      ['hide a message’s previews', 'DELETE', `/api/messages/${f.m1}/previews`],
      ['attach a file', 'POST', `/api/attachments?channelId=${f.general}`, {}],
      ['vote in a poll', 'PUT', `/api/polls/${f.poll.id}/votes`, { answerIds: [f.poll.answers[0].id] }],
      ['vote in a poll for nothing', 'PUT', `/api/polls/${f.poll.id}/votes`, { answerIds: [] }],
      ['end a poll', 'POST', `/api/polls/${f.poll.id}/end`],
      ['lock a thread', 'PUT', `${msg}/thread-lock`, { locked: true }],
      ['follow a thread', 'PUT', `${msg}/thread/follow`, { following: true }],
      // (turning encryption on in a channel: 1.0.0 answers everyone 409 E2EE_OFF, no-e2ee.test.mjs)
    ],
    'a forum and its pages': [
      ['post in a forum', 'SEND', null, { channelId: f.forum, title: 'From a view', content: 'Hello.' }],
      ['change a forum post', 'PATCH', `${fo}/posts/${f.post}`, { title: 'Renamed from a view' }],
      ['close a forum post', 'PATCH', `${fo}/posts/${f.post}`, { closed: true }],
      ['make a forum tag', 'POST', `${fo}/tags`, { name: 'Mine' }],
      ['change a forum tag', 'PATCH', `${fo}/tags/${f.tag}`, { name: 'Renamed' }],
      ['delete a forum tag', 'DELETE', `${fo}/tags/${f.tag}`],
      ['write a page', 'POST', pg, { title: 'From a view', content: 'Hello.' }],
      ['reorder the pages', 'PUT', `${pg}/order`, { order: [f.page] }],
      ['edit a page', 'PUT', `${pg}/${f.page}`, { title: 'House rules', content: 'Edited from a view.', baseVersion: 1 }],
      ['delete a page', 'DELETE', `${pg}/${f.page}`],
      ['take a page’s editing lock', 'POST', `${pg}/${f.page}/lock`],
      ['let go of a page’s editing lock', 'DELETE', `${pg}/${f.page}/lock`],
      ['attach a file to a page', 'POST', `${pg}/${f.page}/files`, {}],
      ['restore a page’s old version', 'POST', `${pg}/${f.page}/versions/1/restore`],
    ],
    'channels and who sees them': [
      ['make a channel', 'POST', `${b}/channels`, { name: 'mine' }],
      ['change a channel', 'PATCH', ch, { topic: 'From a view' }],
      ['reorder the channels', 'PUT', `${b}/channels/order`, { order: [{ id: f.general, parentId: null }] }],
      ['delete a channel', 'DELETE', `${b}/channels/${f.secret}`],
      ['read who a private channel lets in', 'GET', `${b}/channels/${f.secret}/access`],
      ['let someone into a private channel', 'PUT', `${b}/channels/${f.secret}/access`, { kind: 'user', subjectId: member.id }],
      ['take someone out of a private channel', 'DELETE', `${b}/channels/${f.secret}/access/user/${member.id}`],
      ['make a channel moderator', 'PUT', `${ch}/moderators/${member.id}`],
      ['unmake a channel moderator', 'DELETE', `${ch}/moderators/${member.id}`],
      ['read a channel’s permissions', 'GET', `${ch}/permissions`],
      ['set a channel’s permissions', 'PUT', `${ch}/permissions/role/${f.role}`, { allow: '0', deny: '2048' }],
      ['sync a channel’s permissions', 'POST', `${ch}/permissions/sync`],
    ],
    'roles and invites': [
      ['make a role', 'POST', `${b}/roles`, { name: 'Mine' }],
      ['change a role', 'PATCH', `${b}/roles/${f.role}`, { name: 'Renamed' }],
      ['move a role', 'POST', `${b}/roles/${f.role}/move`, { direction: 'up' }],
      ['delete a role', 'DELETE', `${b}/roles/${f.role}`],
      ['give a role', 'PUT', `${b}/roles/${f.role}/members/${member.id}`],
      ['take a role', 'DELETE', `${b}/roles/${f.role}/members/${member.id}`],
      ['pick onboarding roles', 'PUT', `${b}/onboarding/roles`, { roleIds: [] }],
      ['make an invite', 'POST', `${b}/invites`, {}],
      ['delete an invite', 'DELETE', `${b}/invites/${f.invite}`],
      ['read the vanity address', 'GET', `${b}/invites/vanity`],
      ['ask whether a vanity address is free', 'GET', `${b}/invites/vanity/check?slug=sweep-${T}`],
      ['set a vanity address', 'PUT', `${b}/invites/vanity`, { slug: `sweep-${T}` }],
      ['remove the vanity address', 'DELETE', `${b}/invites/vanity`],
    ],
    'webhooks, bots, emoji, GIFs and sounds': [
      ['read a channel’s webhooks', 'GET', `${ch}/webhooks`],
      ['make a webhook', 'POST', `${ch}/webhooks`, { name: 'Mine' }],
      ['reset a webhook’s address', 'POST', `${ch}/webhooks/${f.webhook}/reset`],
      ['rename a webhook', 'PATCH', `${ch}/webhooks/${f.webhook}`, { name: 'Renamed' }],
      ['delete a webhook', 'DELETE', `${ch}/webhooks/${f.webhook}`],
      ['a webhook’s avatar', 'POST', `${ch}/webhooks/${f.webhook}/avatar`, {}],
      ['take off a webhook’s avatar', 'DELETE', `${ch}/webhooks/${f.webhook}/avatar`],
      ['read the outgoing webhooks', 'GET', `${b}/outgoing-webhooks`],
      ['make an outgoing webhook', 'POST', `${b}/outgoing-webhooks`, { name: 'Mine', url: 'https://example.com/hook', events: ['member.joined'], channelIds: [] }],
      ['change an outgoing webhook', 'PATCH', `${b}/outgoing-webhooks/${none}`, { name: 'Renamed' }],
      ['reset an outgoing webhook’s secret', 'POST', `${b}/outgoing-webhooks/${none}/secret`],
      ['try an outgoing webhook', 'POST', `${b}/outgoing-webhooks/${none}/test`],
      ['read an outgoing webhook’s calls', 'GET', `${b}/outgoing-webhooks/${none}/deliveries`],
      ['delete an outgoing webhook', 'DELETE', `${b}/outgoing-webhooks/${none}`],
      ['read the server’s bots', 'GET', `${b}/bots`],
      ['add a bot', 'POST', `${b}/bots`, { botId: none }],
      ['remove a bot', 'DELETE', `${b}/bots/${none}`],
      ['add an emoji', 'POST', `${b}/emoji`, {}],
      ['rename an emoji', 'PATCH', `${b}/emoji/${none}`, { name: 'renamed' }],
      ['delete an emoji', 'DELETE', `${b}/emoji/${none}`],
      ['add a server GIF', 'POST', `${b}/gifs`, {}],
      ['delete a server GIF', 'DELETE', `${b}/gifs/${none}`],
      ['add a sound', 'POST', `${b}/sounds`, {}],
      ['rename a sound', 'PATCH', `${b}/sounds/${none}`, { name: 'renamed' }],
      ['delete a sound', 'DELETE', `${b}/sounds/${none}`],
      ['bring emoji in from a zip', 'POST', `${b}/emoji/zip`, {}],
      ['take the emoji away as a zip', 'GET', `${b}/emoji/zip`],
      ['bring sounds in from a zip', 'POST', `${b}/sounds/zip`, {}],
      ['take the sounds away as a zip', 'GET', `${b}/sounds/zip`],
      ['bring GIFs in from a zip', 'POST', `${b}/gifs/zip`, {}],
      ['take the GIFs away as a zip', 'GET', `${b}/gifs/zip`],
    ],
    'events, onboarding and the server itself': [
      ['make an event', 'POST', `${b}/events`, { name: 'Mine', startsAt: soon, kind: 'place', place: 'Here' }],
      ['change an event', 'PATCH', `${b}/events/${f.event}`, { name: 'Renamed' }],
      ['cancel an event', 'DELETE', `${b}/events/${f.event}`],
      ['mark an event Interested', 'PUT', `${b}/events/${f.event}/interest`, { interested: true }],
      ['change onboarding', 'PUT', `${b}/onboarding`, { welcome: 'From a view' }],
      ['accept the rules', 'POST', `${b}/onboarding/accept`, { version: 0 }],
      ['finish onboarding', 'POST', `${b}/onboarding/done`],
      ['mark the welcome read', 'POST', `${b}/onboarding/seen`],
      ['rename the server', 'PATCH', b, { name: 'Renamed from a view' }],
      ['change the server’s icon', 'POST', `${b}/icon`, {}],
      ['delete the server', 'DELETE', b],
      ['read who the server could go to', 'GET', `${b}/transfer/candidates`],
      ['start a transfer', 'POST', `${b}/transfer`, { userId: member.id }],
      ['cancel a transfer', 'DELETE', `${b}/transfer`],
      ['decline a transfer', 'POST', `${b}/transfer/decline`],
      ['accept a transfer', 'POST', `${b}/transfer/accept`],
      ['read the server’s archive', 'GET', `${b}/export`],
      ['make an archive', 'POST', `${b}/export`, {}],
      ['download the archive', 'GET', `${b}/export/download`],
      ['delete the archive', 'DELETE', `${b}/export`],
      ['read whether the server is public', 'GET', `${b}/public`],
      ['make the server public', 'PUT', `${b}/public`, { public: true }],
    ],
    // (Without LiveKit a call's routes answer 503 before they ask anything: those three are left out then.)
    'calls and stages': [
      ...(voiceOn ? [
        ['join a call', 'POST', `${vo}/voice`],
        ['act on someone in a call', 'POST', `${b}/voice/members/${member.id}`, { action: 'mute' }],
        ['join a stage', 'POST', `${b}/channels/${f.stage}/voice`],
      ] : []),
      ['play a sound', 'POST', `${vo}/voice/sound`, { soundId: none }],
      ['start a stage', 'POST', st, { topic: 'From a view' }],
      ['change a stage', 'PATCH', st, { topic: 'Renamed' }],
      ['end a stage', 'DELETE', st],
      ['raise a hand', 'PUT', `${st}/hand`, { raised: true }],
      ['bring a speaker on', 'PUT', `${st}/speakers/${member.id}`],
      ['take a speaker off', 'DELETE', `${st}/speakers/${member.id}`],
      ['put someone’s hand down', 'DELETE', `${st}/hands/${member.id}`],
    ],
  }
}

/** Try each of them; what comes back is those that were NOT refused (403 or 404; a message that wasn't taken), with what they answered. */
async function notRefused(who, socket, list) {
  const let_through = []
  for (const [what, method, path, body] of list) {
    if (method === 'SEND') {
      const r = await emit(socket, 'message:send', { nonce: crypto.randomUUID(), ...body })
      if (r?.success) let_through.push(`${what}: taken`)
    } else {
      const r = await http(who.cookie, method, path, body)
      if (r.status !== 403 && r.status !== 404) let_through.push(`${what}: ${r.status}`)
    }
  }
  return let_through
}

try {
  await setRank(A.id, 'admin')
  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Private Club' })).json
  const serverId = created.server.id, general = created.defaultChannelId
  await joinByInvite(O, serverId, M)
  const base = `/api/servers/${serverId}`
  const view = (who, mode) => http(who.cookie, 'POST', `/api/instance/servers/${serverId}/view`, { mode })
  const post = (s, content) => emit(s, 'message:send', { channelId: general, content, nonce: crypto.randomUUID() })

  // ------------------------------------------------------------ the list
  const list = await http(A.cookie, 'GET', '/api/instance/servers')
  const row = list.json?.servers?.find((s) => s.id === serverId)
  check('Admins see every server', [200, 'Private Club', 'Otto Owner', 2, false, null], [list.status, row?.name, row?.owner.name, row?.memberCount, row?.member, row?.viewing])
  check('Hosts do not', 403, (await http(H.cookie, 'GET', '/api/instance/servers')).status)

  // ------------------------------------------------------------ read-only
  check('not a member: nothing to see', 404, (await http(A.cookie, 'GET', `${base}/channels`)).status)
  // bit: instance VIEW_SERVERS refused
  check('Hosts cannot look in', 403, (await view(H, 'view')).status)
  const started = await view(A, 'view')
  check('View as Admin', [200, 'view'], [started.status, started.json?.server?.adminView])
  check('channels, history and members open', [200, 200, 200], [
    (await http(A.cookie, 'GET', `${base}/channels`)).status,
    (await http(A.cookie, 'GET', `${base}/channels/${general}/messages`)).status,
    (await http(A.cookie, 'GET', `${base}/members`)).status,
  ])
  check('it knows it is an admin view', 'view', (await http(A.cookie, 'GET', `${base}/me`)).json?.adminView)
  check('listed among your servers, marked', 'view', (await http(A.cookie, 'GET', '/api/servers')).json.servers.find((s) => s.id === serverId)?.adminView)
  const aSocket = await connect(A), oSocket = await connect(O), mSocket = await connect(M)
  sockets.push(aSocket, oSocket, mSocket)
  const oSeen = { deleted: 0 }, mSeen = []
  oSocket.on('server:deleted', () => oSeen.deleted++)
  mSocket.on('server:removed', (r) => mSeen.push(r))
  check('can follow a channel live', true, (await emit(aSocket, 'channel:join', { channelId: general })).success)
  await emit(oSocket, 'channel:join', { channelId: general })
  await post(oSocket, 'owner speaking')
  await sleep(300)
  check('and sees messages arrive', true, aSocket.received.messages.some((m) => m.content === 'owner speaking'))
  check('read-only: cannot post', false, (await post(aSocket, 'hello from view')).success)
  check('read-only: cannot remove anyone', 403, (await http(A.cookie, 'DELETE', `${base}/members/${M.id}`)).status)

  // ------------------------------------------------------------ as a moderator
  const mod = await view(A, 'moderate')
  check('View as Moderator', [200, 'moderate'], [mod.status, mod.json?.server?.adminView])
  const sent = await post(aSocket, 'Please keep it civil.')
  await sleep(300)
  check('can post', true, sent.success)
  const seen = oSocket.received.messages.find((m) => m.content === 'Please keep it civil.')
  check('marked as by an instance Admin, live', true, seen?.viaAdmin)
  const history = (await http(O.cookie, 'GET', `${base}/channels/${general}/messages`)).json.messages
  check('and in history', [true, false], [history.find((m) => m.content === 'Please keep it civil.')?.viaAdmin, history.find((m) => m.content === 'owner speaking')?.viaAdmin])
  const mMsg = await post(mSocket, 'something rude')
  check("delete someone's message", 204, (await http(A.cookie, 'DELETE', `${base}/channels/${general}/messages/${mMsg.messageId}`)).status)
  check('nobody removes the Master', 403, (await http(A.cookie, 'DELETE', `${base}/members/${O.id}`)).status)
  check('remove a member', 204, (await http(A.cookie, 'DELETE', `${base}/members/${M.id}`)).status)
  await sleep(300)
  check('they are told an Admin did it', [true], mSeen.map((r) => r.byAdmin))
  check('and can look it up later', true, (await http(M.cookie, 'GET', `${base}/my-removal`)).json?.removal?.byAdmin)

  // ------------------------------------------------------------ ending it
  const own = (await http(A.cookie, 'POST', '/api/servers', { name: 'Ada Place' })).json.server
  check('a member opens it as usual', 409, (await http(A.cookie, 'POST', `/api/instance/servers/${own.id}/view`, { mode: 'view' })).status)
  check('exit', 204, (await http(A.cookie, 'DELETE', `/api/instance/servers/${serverId}/view`)).status)
  check('closed again', 404, (await http(A.cookie, 'GET', `${base}/channels`)).status)
  await view(A, 'view')
  await query(`update admin_views set expires_at = now() - interval '1 minute' where user_id = $1`, [A.id])
  check('it expires', 404, (await http(A.cookie, 'GET', `${base}/channels`)).status)
  await view(A, 'view')
  await setRank(A.id, 'host')
  check('losing the permission ends it', 404, (await http(A.cookie, 'GET', `${base}/channels`)).status)
  await setRank(A.id, 'admin')

  // ------------------------------------------------------------ deleting
  // bit: instance DELETE_SERVERS refused
  check('Hosts cannot delete servers', 403, (await http(H.cookie, 'DELETE', `/api/instance/servers/${serverId}`)).status)
  // bit: instance DELETE_SERVERS granted
  check('Admins can', 204, (await http(A.cookie, 'DELETE', `/api/instance/servers/${serverId}`)).status)
  await sleep(300)
  check('its members hear it', 1, oSeen.deleted)
  check('gone', 0, (await query(`select 1 from servers where id = $1`, [serverId])).length)

  const log = await query(`select action, details from audit_log where actor_id = $1 order by created_at`, [A.id])
  const actions = log.map((l) => l.action)
  check('views, deletes, removals by Admins are logged', [true, true, true, true],
    ['server.admin-view', 'message.delete', 'member.kick', 'server.delete'].map((a) => actions.includes(a)))
  check('marked as by an Admin', [true, true, true], ['message.delete', 'member.kick', 'server.delete'].map((a) => log.find((l) => l.action === a)?.details.byAdmin === true))

  // ============================================================ read-only is read-only (0.9.13)
  // Vic's role holds View servers and nothing else. Its place is below Admin's, so Ada can change who holds it.
  ;[viewers] = await query(`insert into instance_roles (name, permissions, position) values ($1, $2, 1) returning id`, [`${P} viewers ${T}`, VIEW_SERVERS])
  const holds = (permissions) => query(`update instance_roles set permissions = $2 where id = $1`, [viewers.id, permissions])
  const rank = (who, roleId) => http(A.cookie, 'PATCH', `/api/instance/users/${who.id}`, { roleId })
  const [{ id: userRole }] = await query(`select id from instance_roles where builtin = 'user'`)
  await query(`update "user" set role = 'member', instance_role_id = $2 where id = $1`, [V.id, viewers.id])
  const f = await hall(W, N)
  const hb = f.base, hch = `${hb}/channels/${f.general}`, hmsg = `${hch}/messages/${f.m1}`
  const look = (mode) => http(V.cookie, 'POST', `/api/instance/servers/${f.serverId}/view`, { mode })
  const status = async (method, path, body) => (await http(V.cookie, method, path, body)).status

  // bit: instance VIEW_SERVERS granted
  check('with View servers alone: the Servers list, and a look in, read-only', [200, 200, 'view'], [(await http(V.cookie, 'GET', '/api/instance/servers')).status, ...(({ status, json }) => [status, json?.server?.adminView])(await look('view'))])
  // bit: instance MODERATE_SERVERS refused
  check('…and not as a moderator', 403, (await look('moderate')).status)
  const vS = await connect(V)
  sockets.push(vS)
  const heard = { left: [], typing: [], reactions: [], votes: [], edits: [], events: [], safety: [] }
  f.oS.on('member:left', (e) => heard.left.push(e.userId))
  f.oS.on('typing:update', (e) => heard.typing.push(e.userId))
  f.oS.on('message:reaction', (e) => heard.reactions.push(e.userId))
  f.oS.on('poll:updated', (e) => heard.votes.push(e.pollId))
  f.oS.on('message:edited', (e) => heard.edits.push(e.id))
  f.oS.on('events:changed', (e) => heard.events.push(e.serverId))
  f.oS.on('server:safety', (e) => heard.safety.push(e.serverId))
  await emit(f.oS, 'channel:join', { channelId: f.general })

  // ------------------------------------------------------------ what a look shows: what a member who sees every channel sees
  const get = async (path) => http(V.cookie, 'GET', path)
  const me = (await get(`${hb}/me`)).json
  check('it knows it is read-only, with View channel and Read history and nothing else', ['view', '5'], [me?.adminView, String(me?.permissions)])
  const channelList = (await get(`${hb}/channels`)).json.channels
  check('every channel, the private one too', [true, true, true], [f.secret, f.forum, f.pages].map((id) => channelList.some((c) => c.id === id)))
  check('…and what was said in it', true, (await get(`${hb}/channels/${f.secret}/messages`)).json?.messages?.some((m) => m.id === f.hidden))
  check('history, pins, a thread, the threads, search, and who reacted', [200, 200, 200, 200, 200, 200], [
    (await get(`${hch}/messages`)).status, (await get(`${hch}/pins`)).status, (await get(`${hmsg}/thread`)).status, (await get(`${hb}/threads`)).status,
    (await get(`${hb}/search?q=speaking`)).status, (await get(`/api/messages/${f.m2}/reactions/${thumb}`)).status])
  const memberList = (await get(`${hb}/members`)).json?.members ?? []
  check('the members, and they are not among them', [2, false], [memberList.length, memberList.some((m) => m.id === V.id)])
  check('roles, who holds one, a member’s profile here, emoji, GIFs and sounds', [200, 200, 200, 200, 200, 200], [
    (await get(`${hb}/roles`)).status, (await get(`${hb}/roles/${f.role}/members`)).status, (await get(`${hb}/profiles/${N.id}`)).status,
    (await get(`${hb}/emoji`)).status, (await get(`${hb}/gifs`)).status, (await get(`${hb}/sounds`)).status])
  const pagesSeen = (await get(`/api/channels/${f.pages}/pages`)).json
  check('a forum’s posts and tags, the pages (not to edit), a page and its history', [200, 200, 1, false, 200, 200], [
    (await get(`${hb}/channels/${f.forum}/posts`)).status, (await get(`${hb}/channels/${f.forum}/tags`)).status, pagesSeen?.pages?.length, pagesSeen?.canEdit,
    (await get(`/api/channels/${f.pages}/pages/${f.page}`)).status, (await get(`/api/channels/${f.pages}/pages/${f.page}/versions`)).status])
  const pollSeen = (await get(`/api/polls/${f.poll.id}`)).json?.poll
  check('a poll, without its results (they have not voted, and cannot)', [true, null], [!!pollSeen, pollSeen?.results ?? null])
  check('events, who is in voice, a stage, the welcome', [200, 200, 200, 200, 200], [
    (await get(`${hb}/events`)).status, (await get(`${hb}/events/${f.event}`)).status, (await get(`${hb}/voice`)).status,
    (await get(`${hb}/channels/${f.stage}/stage`)).status, (await get(`${hb}/onboarding`)).status])
  // What a plain member's own page shows of these, a look shows too: nothing of anyone else's.
  check('nothing waits for them to answer; no invite or transfer is theirs', [[200, 0], [200, 0], [200, null]], [
    (({ status, json }) => [status, json?.held?.length])(await get(`${hb}/held`)), (({ status, json }) => [status, json?.invites?.length])(await get(`${hb}/invites`)),
    (({ status, json }) => [status, json?.transfer ?? null])(await get(`${hb}/transfer`))])
  check('can follow a channel live, the private one too', [true, true], [(await emit(vS, 'channel:join', { channelId: f.general })).success, (await emit(vS, 'channel:join', { channelId: f.secret })).success])

  // ------------------------------------------------------------ and what it changes: nothing
  const before = await standing(f.serverId)
  const voiceOn = (await http(null, 'GET', '/api/instance')).json.instance.voiceEnabled
  for (const [area, list] of Object.entries(everyChange(f, N, voiceOn))) check(`a look changes nothing, and is shown no more than a member: ${area}`, [], await notRefused(V, vS, list))
  // No call can be joined, so there is no screen, camera or invitation to give: each says so, and giving back a place they never had does nothing.
  const vo = `${hb}/channels/${f.voice}/voice`
  if (!voiceOn) console.log('SKIP  …and no call: voice is off on this instance')
  else check('…and no call: nothing to share, show or invite to', [403, 409, 409, 409, 204, 204], [
    await status('POST', vo), await status('POST', `${vo}/screen`), await status('POST', `${vo}/camera`), await status('POST', `${vo}/invite`, { userId: N.id }),
    await status('DELETE', `${vo}/screen`), await status('DELETE', `${vo}/camera`)])
  // A message can be forwarded out, as any reader's can, but not into the server.
  const forwarded = await http(V.cookie, 'POST', `/api/messages/${f.m1}/forward`, { to: [f.general] })
  check('…and nothing forwarded into it', 'NO_SEND', forwarded.json?.results?.[0]?.code ?? forwarded.status)
  await emit(vS, 'channel:join', { channelId: f.general })
  vS.emit('typing:start', { channelId: f.general })
  await sleep(400)
  check('nobody sees them typing, leaving, reacting or voting', [[], [], [], [], [], [], []], [heard.typing, heard.left, heard.reactions, heard.votes, heard.edits, heard.events, heard.safety])
  check('nothing in the server is as it wasn’t', before, await standing(f.serverId))
  // Where they have read up to is their own, and stays theirs.
  check('their own place in a channel, a thread and a page is kept', [204, 204, 200], [
    await status('POST', `${hch}/read`, { messageId: f.m2 }), await status('POST', `${hmsg}/thread/read`),
    await status('PUT', `/api/users/me/notifications/${f.serverId}/channels/${f.general}`, { level: 'mentions' })])

  // ------------------------------------------------------------ as a moderator: by what that view holds
  await holds(VIEW_SERVERS | MODERATE_SERVERS)
  // bit: instance MODERATE_SERVERS granted
  check('with Moderate servers too: a look in as a moderator', [200, 'moderate'], (({ status, json }) => [status, json?.server?.adminView])(await look('moderate')))
  const locked = await http(V.cookie, 'PATCH', `${hb}/safety`, { lockdown: true })
  check('lock the server down', [200, true, 'Vic Viewer'], [locked.status, !!locked.json?.lockedDownAt, locked.json?.lockedDownBy])
  check('…and lift it', [200, null], (({ status, json }) => [status, json?.lockedDownAt])(await http(V.cookie, 'PATCH', `${hb}/safety`, { lockdown: false })))
  check('read the safety settings and a raid’s joiners, not change them', [200, 200, 403, 403], [
    await status('GET', `${hb}/safety`), await status('GET', `${hb}/safety/raid`), await status('PATCH', `${hb}/safety`, { newMemberWaitMinutes: 10 }), await status('POST', `${hb}/filters`, { name: 'Mine', words: ['zonk'] })])
  const queue = await get(`${hb}/reports`)
  check('read the reports and what is held', [200, 2, 1], [queue.status, queue.json?.open, queue.json?.held])
  // A report about the Master's own message went to the instance's Admins as it was filed (0.9.18, slice 6d: the
  // Master is this server's only moderator, and nobody can handle a report about themselves), so there's none to pass up
  check('close a report; one about the Master went up as it was filed, so passing it up again is refused', [204, true, 409],
    [await status('POST', `/api/reports/${f.toClose}/resolve`, { outcome: 'dismissed' }), !!(await query(`select passed_up_at from reports where id = $1`, [f.toPassUp]))[0]?.passed_up_at,
      await status('POST', `/api/reports/${f.toPassUp}/pass-up`)])

  // ------------------------------------------------------------ the Master can't act on a look (0.9.18)
  // Someone only looking in isn't a member: banning them made a ban row while the look went on reading
  const banLook = await http(W.cookie, 'PUT', `${hb}/bans/${V.id}`, { reason: 'nosy' })
  check('the Master can’t ban an Admin who is only looking in, nor remove them', [404, 'They’re not a member of this server.', 0, 404],
    [banLook.status, banLook.json?.message?.replace("'", '’'), (await query(`select count(*)::int n from server_bans where server_id = $1 and user_id = $2`, [f.serverId, V.id]))[0].n,
      (await http(W.cookie, 'DELETE', `${hb}/members/${V.id}`)).status])
  check('post what was held', 200, await status('POST', `${hb}/held/${f.held}/post`))
  const said = await emit(vS, 'message:send', { channelId: f.general, content: 'Keep it civil. https://example.com/rules', nonce: crypto.randomUUID() })
  const asked = await emit(vS, 'message:send', { channelId: f.forum, title: 'From a moderator', content: 'Search before you post.', nonce: crypto.randomUUID() })
  check('post, in a forum too, and react', [true, true, 204], [said.success, asked.success, await status('PUT', `/api/messages/${f.m1}/reactions/${party}`)])
  check('vote, as reacting lets them', 200, await status('PUT', `/api/polls/${f.poll.id}/votes`, { answerIds: [f.poll.answers[0].id] }))
  check('time out and bring back a member', [200, 204], [await status('POST', `${hb}/members/${N.id}/timeout`, { minutes: 10 }), await status('DELETE', `${hb}/members/${N.id}/timeout`)])
  check('but not what a moderator there couldn’t: channels, roles, settings, a membership of their own', [403, 403, 403, 404, 404], [
    await status('POST', `${hb}/channels`, { name: 'mine' }), await status('POST', `${hb}/roles`, { name: 'Mine' }), await status('PATCH', hb, { name: 'Renamed' }),
    await status('DELETE', `${hb}/leave`), await status('PUT', `${hb}/events/${f.event}/interest`, { interested: true })])

  // ------------------------------------------------------------ the permission, at every request
  await holds(VIEW_SERVERS)
  check('Moderate servers taken from the role: the moderator’s look is over at the next request, not turned into a read-only one', [404, false], [
    await status('GET', `${hb}/channels`), (await emit(vS, 'message:send', { channelId: f.general, content: 'still here?', nonce: crypto.randomUUID() })).success])
  check('a look in read-only again', [200, 'view'], (({ status, json }) => [status, json?.server?.adminView])(await look('view')))

  // ------------------------------------------------------------ what they wrote there as a moderator isn't theirs to change now
  const after = await standing(f.serverId)
  heard.reactions.length = 0; heard.edits.length = 0
  check('read-only again: their own earlier message, post, reaction and vote stay as they are', [403, 403, 403, 403, 403, 403, 403, 403], [
    await status('PATCH', `${hch}/messages/${said.messageId}`, { content: 'edited while read-only' }),
    await status('DELETE', `${hch}/messages/${said.messageId}`),
    await status('DELETE', `/api/messages/${said.messageId}/previews`),
    await status('PATCH', `${hb}/channels/${f.forum}/posts/${asked.messageId}`, { title: 'Renamed while read-only' }),
    await status('DELETE', `/api/messages/${f.m1}/reactions/${party}`),
    await status('PUT', `/api/messages/${f.m2}/reactions/${thumb}`),
    await status('PUT', `/api/polls/${f.poll.id}/votes`, { answerIds: [] }),
    await status('PUT', `${hch}/messages/${said.messageId}/thread/follow`, { following: false })])
  await sleep(300)
  check('…and nobody hears otherwise', [[], [], after], [heard.reactions, heard.edits, await standing(f.serverId)])

  // ------------------------------------------------------------ a look ends when its permission does, live connections too
  const hears = async (text) => {
    await f.send(f.oS, f.general, { content: text })
    await sleep(400)
    return vS.received.messages.some((m) => m.content === text)
  }
  await emit(vS, 'channel:join', { channelId: f.general })
  check('while it lasts, messages arrive live', true, await hears('one'))
  check('Ada gives Vic the User role', 204, (await rank(V, userRole)).status)
  await sleep(300)
  check('at once: nothing over HTTP, nothing more live, and the server is gone from their list', [404, false, false], [
    await status('GET', `${hb}/channels`), await hears('two'), (await get('/api/servers')).json.servers.some((s) => s.id === f.serverId)])
  check('…and the role given back doesn’t bring the look back by itself', [204, 404], [(await rank(V, viewers.id)).status, await status('GET', `${hb}/channels`)])
  // …and when its time does: the two hours, cut short here.
  await look('view')
  await emit(vS, 'channel:join', { channelId: f.general })
  check('a new look: live again', true, await hears('three'))
  await query(`update admin_views set expires_at = now() - interval '1 minute' where user_id = $1`, [V.id])
  check('its time over: nothing over HTTP at once', 404, await status('GET', `${hb}/channels`))
  // The live connection is let go by a sweep (every 30 seconds): wait for one.
  let still = true
  for (let i = 0; i < 14 && still; i++) { await sleep(2600); still = await hears(`four ${i}`) }
  check('…and nothing more live within the minute', false, still)

  // ------------------------------------------------------------ a member's own, from before (0.9.13)
  // Vic looks in, then joins: a member now, with the look's row left over. Ending it must not take a member's rooms.
  check('a look, then joining the server as a member', 200, (await look('view')).status)
  await joinByInvite(W, f.serverId, V)
  await emit(vS, 'channel:join', { channelId: f.general })
  check('a member: their role changes, and the old look ends without taking their rooms', [204, true, 0], [
    (await rank(V, userRole)).status, await hears('five'), (await query(`select count(*)::int n from admin_views where user_id = $1`, [V.id]))[0].n])
  // As a member they make an invite and a poll, write a message, and have one held; then they leave and look in read-only.
  const invite = (await http(V.cookie, 'POST', `${hb}/invites`, {})).json?.invite?.id
  const myPoll = await f.send(vS, f.general, { content: '', poll: { question: 'Lunch?', answers: [{ text: 'Yes' }, { text: 'No' }], hours: 24 } })
  const linked = await f.send(vS, f.general, { content: 'see https://example.com/notes' })
  const myHeld = await f.send(vS, f.general, { content: 'free nitro for all' })
  const pollId = (await query(`select id from polls where message_id = $1`, [myPoll.messageId]))[0]?.id
  check('as a member: an invite, a poll, a message and a held one of their own', [true, true, true, true], [!!invite, !!pollId, !!linked.messageId, !!myHeld.held?.id])
  check('they leave, and look in read-only again', [204, 204, 200], [await status('DELETE', `${hb}/leave`), (await rank(V, viewers.id)).status, (await look('view')).status])
  check('what they made as a member, read-only, they leave as it is', [403, 403, 404, 403], [
    await status('DELETE', `${hb}/invites/${invite}`), await status('POST', `/api/polls/${pollId}/end`),
    await status('DELETE', `/api/held/${myHeld.held?.id}`), await status('DELETE', `/api/messages/${linked.messageId}/previews`)])
  check('…and so it is', [1, null, 'waiting', false], (await query(`select
    (select count(*)::int from invites where id = $1) invite, (select ended_at from polls where id = $2) ended,
    (select status from held_messages where id = $3) held, (select previews_hidden from messages where id = $4) hidden`, [invite, pollId, myHeld.held?.id, linked.messageId])).map((r) => [r.invite, r.ended, r.held, r.hidden])[0])
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const s of sockets) s.disconnect()
  for (const u of users) {
    for (const s of await query(`select id from servers where owner_id = $1`, [u.id])) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
  // Its holder is gone by now; the built-in roles' places were never moved.
  if (viewers) await query(`delete from instance_roles where id = $1`, [viewers.id])
}
await finish()
