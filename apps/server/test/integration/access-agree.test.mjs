// The two copies of the access rules agree (0.10.0, K2 A1). lib/access.ts decides for one request (getChannelAccess,
// then can() for each bit) and writes the same rules again for lists: visibleChannelsSql (the channel list, search,
// cleanup), visibleChannelsInSql over memberAccesses (Home's lists across servers), channelPermissionsOf and
// channelPermissionsIn (the bits a channel list shows, held messages), channelViewers (who hears a channel's
// activity), membersSeeing (who leaves a channel's room when access goes), seesChannelSql (the member list with
// ?channelId=). Its own comment says a change has to be made in both. Here every person of the cast (cast.mjs: the
// walk's fixture and a seeded population) is asked about every channel of its server, a DM and a group, by the server's
// own code (access-agree.oracle.ts, run with tsx) and over HTTP (the channel list, a channel's messages, search, the
// member list), and each answer is held to getChannelAccess's. A difference the rules mean is asserted with its reason;
// any other fails with the pair, the copy and where that copy is used. Again with each lockable lock on, all four
// together, with @everyone not given View channel (the "verified role" setup), and with @everyone not given Read
// history. Channel bits are asked over the server's list, of each channel alone and without the categories.
//   ACCESS_AGREE_SEED=7 node apps/server/test/integration/run.mjs access-agree   (another population; printed at the start)
// A difference found and not yet fixed (KNOWN below) is told apart and printed as TODO with its finding, not failed,
// the way node:test's `todo` is in the unit tests; once none is left, the line says so, and the fix makes it a check.
// K2's four (K2-1..K2-4) were fixed in 0.10.0 F9a and are checks now: search asks Read history per channel, a look
// carries the locks, "nobody's View is denied" is the whole server only when @everyone holds View, and the channel list
// and search ask no View or Read history server-wide first.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { check, finish, http, query, REPO, T } from './helpers.mjs'
import { BIT, buildCast } from './cast.mjs'

const SEED = Number(process.env.ACCESS_AGREE_SEED ?? 1)
console.log(`# access-agree: seed ${SEED} (ACCESS_AGREE_SEED=<n> for another population)`)
const P = 'it-agree'
const started = Date.now()
const ALL = (1n << 35n) - 1n
const VIEW = BIT.VIEW_CHANNEL, READ = BIT.READ_HISTORY

// Where each copy is used, so a failure says what it breaks
const USED = {
  visibleChannelsSql: 'routes/channels (the channel list), routes/search (pages; messages by readableChannelsSql), lib/cleanup (moderatedChannels)',
  visibleChannelsInSql: 'lib/voice (Home\'s Voice card), lib/serverEvents (Home\'s Events card)',
  channelPermissionsOf: 'routes/channels (the bits each channel shows), lib/cleanup',
  channelPermissionsIn: 'lib/held (Home\'s held messages count)',
  channelViewers: 'lib/channelEvents (who hears a channel\'s activity), routes/channelAccess (the private list\'s viewers), through seenByWholeServer',
  membersSeeing: 'routes/roles (sockets leaving rooms on a role change), lib/threads (followers told of a reply)',
}
// The differences found here and not yet fixed: each is told apart from any other and kept as a TODO (none left)
const KNOWN = {}
const known = Object.fromEntries(Object.keys(KNOWN).map((k) => [k, []]))

/** The server's own answers (access-agree.oracle.ts, the question on its standard input). */
function oracle(input) {
  const run = spawnSync(path.join(REPO, 'apps/server/node_modules/.bin/tsx'), ['test/integration/access-agree.oracle.ts'],
    { cwd: path.join(REPO, 'apps/server'), input: JSON.stringify(input), encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 })
  const line = run.stdout?.split('\n').find((l) => l.startsWith('ORACLE '))
  if (!line) throw new Error(`the oracle gave no answer (exit ${run.status}): ${(run.stderr ?? '').trim().split('\n').slice(-5).join(' | ')}`)
  return JSON.parse(line.slice('ORACLE '.length))
}

let cast, pairCount = 0
try {
  cast = await buildCast(P, { seed: SEED })
  const { people, channels } = cast
  const S = cast.serverId
  const name = Object.fromEntries(Object.entries(people).map(([tag, u]) => [u.id, tag]))
  const chName = Object.fromEntries(Object.entries(channels).map(([key, c]) => [c.id, key]))
  chName[cast.dm] = 'dm'; chName[cast.group] = 'group'
  const ids = Object.values(people).map((u) => u.id)
  const serverChannels = Object.values(channels).map((c) => c.id)
  const memberIds = [...cast.members]
  console.log(`(the cast: ${ids.length} people, ${serverChannels.length} channels of the server, a DM and a group; seeded roles ${JSON.stringify(cast.population.roles.map((r) => r.permissions))}, seeded channels ${JSON.stringify(cast.population.extra)})`)

  // One message with the same word in every channel that holds messages, for search
  const WORD = `agreeword${T % 1_000_000}`
  const texted = ['general', 'private', 'synced', 'unsynced', 'roleConflict', 'userBeatsRole', 'age', 'readonly', 'seed0', 'seed1', 'seed2'].map((k) => channels[k].id)
  for (const c of texted) await query(`insert into messages (channel_id, author_id, content) values ($1, $2, $3)`, [c, people.principal.id, `${WORD} in ${chName[c]}`])
  // Who asks over HTTP: everyone with a cookie who can. Not a deactivated account (the API refuses it), the bot (a token,
  // not a cookie), nor the demo account (one only ever signs in with its token: its cookie session isn't one)
  const askers = Object.entries(people).filter(([tag, u]) => u.cookie && !['deact', 'demo'].includes(tag))

  async function compare(variant, { overHttp }) {
    const data = oracle({ serverId: S, people: ids, channels: serverChannels, dms: [cast.dm, cast.group], members: memberIds })
    const adults = new Set(data.adults)
    const wrong = Object.fromEntries(Object.keys(USED).map((k) => [k, []]))
    const by = { listedClosed: [], lookOutOfMembers: [], viewersUnaged: [], narrowed: [] }
    const at = (p, c) => `${variant}: ${name[p]}/${chName[c]}`
    for (const p of ids) {
      const me = data.people[p]
      const look = !!me.server?.adminView
      for (const c of serverChannels) {
        pairCount++
        const d = me.channels[c]
        const gated = !d.access && d.asAdult === true // closed only by the age question
        const sees = d.access || gated // the rules apart from the age question
        const bits = d.access ? BigInt(d.bits) : gated ? BigInt(d.asAdultBits) : 0n
        // visibleChannelsSql: the age question isn't its (the channel list shows the name, with the question)
        const listed = me.visible.includes(c)
        if (listed !== sees) wrong.visibleChannelsSql.push(`${at(p, c)}: listed ${listed}, getChannelAccess ${d.access}`)
        if (listed && gated) by.listedClosed.push(`${name[p]}/${chName[c]}`)
        // visibleChannelsInSql over memberAccesses: the same for a member; nothing for a look (members only)
        const listedIn = me.visibleIn.includes(c)
        if (me.member ? listedIn !== listed : listedIn) wrong.visibleChannelsInSql.push(`${at(p, c)}: ${listedIn}, visibleChannelsSql ${listed}`)
        if (look && !me.member && d.access && !listedIn) by.lookOutOfMembers.push(name[p])
        // channelPermissionsOf: every bit can() gives, where they see it; no View where they don't
        if (me.server) {
          const of = BigInt(d.of ?? '0') & ALL
          if (sees ? of !== bits : (of & VIEW) !== 0n) wrong.channelPermissionsOf.push(`${at(p, c)}: ${of} where can() gives ${sees ? bits : 'no View'}`)
        } else if (d.of !== null) wrong.channelPermissionsOf.push(`${at(p, c)}: ${d.of} with no access to the server`)
        // channelPermissionsIn: what channelPermissionsOf says, for a member; nothing for a look
        if (me.member ? d.in !== d.of : d.in !== null) wrong.channelPermissionsIn.push(`${at(p, c)}: ${d.in}, channelPermissionsOf ${d.of}`)
        // …asked of that channel alone, and (channelPermissionsIn) in a list without the categories, as lib/held asks:
        // the same answer (round 1's read: a lookup by the wrong channel ids passed while the category was in the list)
        if ((d.ofAlone ?? null) !== (d.of ?? null)) wrong.channelPermissionsOf.push(`${at(p, c)}: alone ${d.ofAlone}, in the server's list ${d.of}`)
        if ((d.inAlone ?? null) !== (d.in ?? null)) wrong.channelPermissionsIn.push(`${at(p, c)}: alone ${d.inAlone}, in the server's list ${d.in}`)
        if ('inNoCategories' in d && (d.inNoCategories ?? null) !== (d.in ?? null)) wrong.channelPermissionsIn.push(`${at(p, c)}: without the categories ${d.inNoCategories}, with them ${d.in}`)
        // channelViewers: members who see it, apart from the age question; channelEvents' adultsAmong narrows it after
        // (K2-3 until 0.10.0 F9a: a channel nobody's View is denied in was taken as the whole server's, though a member
        // whose roles give no View can't open it)
        const viewer = data.viewers[c].includes(p)
        if (viewer !== (me.member && sees)) wrong.channelViewers.push(`${at(p, c)}: a viewer ${viewer}, getChannelAccess ${d.access}`)
        if (viewer && gated) by.viewersUnaged.push(`${name[p]}/${chName[c]}`)
        if (viewer && channels.age.id === c && adults.has(p) !== d.access) by.narrowed.push(`${name[p]}/${chName[c]}`)
        // membersSeeing: members who open it, the age question included
        const seeing = data.seeing.includes(`${p}:${c}`)
        if (seeing !== (me.member && d.access)) wrong.membersSeeing.push(`${at(p, c)}: seeing ${seeing}, getChannelAccess ${d.access}`)
        if (look && d.access && (seeing || viewer)) wrong.membersSeeing.push(`${at(p, c)}: a look in a members-only answer`)
      }
      // A DM and a group: their people, nobody else, not even an Admin
      for (const c of [cast.dm, cast.group]) {
        pairCount++
        const viewer = data.viewers[c].includes(p)
        if (viewer !== me.channels[c].access) wrong.channelViewers.push(`${at(p, c)}: a viewer ${viewer}, getChannelAccess ${me.channels[c].access}`)
      }
    }
    // channelAudience: the server's room exactly where every member sees the channel, else the viewers' own rooms (0.10.0
    // F9a: "nobody's View is denied" alone was taken as the whole server)
    const audienceWrong = []
    for (const c of serverChannels) {
      const everyMember = memberIds.every((p) => data.people[p].channels[c].access || data.people[p].channels[c].asAdult === true)
      if (data.whole[c] && !everyMember) audienceWrong.push(`${variant}: ${chName[c]}: seenByWholeServer, while a member can't open it`)
      const want = data.whole[c] ? [`server:${S}`] : data.viewers[c].length ? data.viewers[c].map((p) => `user:${p}`).sort() : ['nobody']
      const got = [...data.audience[c]].sort()
      if (JSON.stringify(got) !== JSON.stringify(want)) audienceWrong.push(`${variant}: ${chName[c]}: told ${got.length} room(s) (${got.slice(0, 2).join(', ')}…), want ${want.length}`)
    }
    check(`[${variant}] channelAudience tells the server's room only where every member sees the channel, else exactly its viewers`, [], audienceWrong.slice(0, 20))
    for (const [copy, list] of Object.entries(wrong)) check(`[${variant}] ${copy} agrees with getChannelAccess and can() (used in ${USED[copy]})`, [], list.slice(0, 20))
    // The differences the rules mean, each where it should be and nowhere else
    const notAdult = memberIds.filter((p) => !adults.has(p) && data.people[p].channels[channels.age.id].asAdult === true).map((p) => `${name[p]}/age`).sort()
    check(`[${variant}] by design: the 18+ channel is listed to those who haven't said they're 18, and opened by none of them (getChannelAccess: "Its name still shows in the channel list, with the question")`,
      notAdult, by.listedClosed.sort())
    check(`[${variant}] by design: channelViewers asks no age (an 18+ channel's room is narrowed after it, channelEvents' adultsAmong), and narrowed it is exactly who opens it`,
      [notAdult, []], [by.viewersUnaged.sort(), by.narrowed])
    check(`[${variant}] by design: an Admin's look is in no members-only answer (memberAccesses, channelViewers, membersSeeing), while getChannelAccess opens channels to it`,
      ['admMod', 'admViewer'], [...new Set(by.lookOutOfMembers)].sort())
    if (!overHttp) return data

    // ------------------------------------------------------------ over HTTP
    const httpWrong = { list: [], bits: [], messages: [], search: [], members: [], membersAsked: [] }
    for (const [tag, u] of askers) {
      const me = data.people[u.id]
      const res = await http(u.cookie, 'GET', `/api/servers/${S}/channels`)
      if (!me.server) { if (res.status !== 404) httpWrong.list.push(`${variant}: ${tag}: ${res.status} with no access`); continue }
      const shown = new Map((res.json?.channels ?? []).map((c) => [c.id, c]))
      for (const c of serverChannels) {
        const d = me.channels[c]
        const sees = d.access || d.asAdult === true
        // (K2-4 until 0.10.0 F9a: nothing listed to a member whose roles give no View server-wide)
        if (shown.has(c) !== sees) httpWrong.list.push(`${variant}: ${tag}/${chName[c]}: listed ${shown.has(c)}, getChannelAccess ${d.access}`)
        if (shown.has(c) && d.access && BigInt(shown.get(c).permissions) !== BigInt(d.bits)) httpWrong.bits.push(`${variant}: ${tag}/${chName[c]}: shows ${shown.get(c).permissions}, can() gives ${d.bits}`)
        if (shown.has(c) && !d.access && BigInt(shown.get(c).permissions) !== 0n) httpWrong.bits.push(`${variant}: ${tag}/${chName[c]}: a closed 18+ channel shows ${shown.get(c).permissions}`)
        if (channels[chName[c]].type === 'category') continue
        const got = (await http(u.cookie, 'GET', `/api/servers/${S}/channels/${c}/messages?limit=1`)).status
        const want = !d.access ? 404 : (BigInt(d.bits) & READ) ? 200 : 403
        if (got !== want) httpWrong.messages.push(`${variant}: ${tag}/${chName[c]}: ${got}, want ${want}`)
      }
      const found = await http(u.cookie, 'GET', `/api/servers/${S}/search?q=${WORD}`)
      const inSearch = new Set((found.json?.results ?? []).map((r) => r.channelId))
      for (const c of texted) {
        const d = me.channels[c]
        const reads = d.access && (BigInt(d.bits) & READ) !== 0n
        // (K2-1 and K2-4 until 0.10.0 F9a: Read history was asked server-wide only, and nothing found without View or Read
        // history server-wide, whatever a channel's own permissions said)
        if (inSearch.has(c) !== reads) httpWrong.search.push(`${variant}: ${tag}/${chName[c]}: found ${inSearch.has(c)}, can() says open ${d.access} and Read history ${reads}`)
        // The member list with ?channelId= of a channel they can't open reads as one that isn't there (S121, 0.10.0 F9a)
        if (!d.access && channels[chName[c]].type !== 'category') {
          const res = await http(u.cookie, 'GET', `/api/servers/${S}/members?channelId=${c}&limit=1`)
          if (res.status !== 200 || JSON.stringify(res.json) !== JSON.stringify({ members: [], total: 0, next: null })) httpWrong.membersAsked.push(`${variant}: ${tag}/${chName[c]}: ${res.status} ${JSON.stringify(res.json).slice(0, 80)}`)
        }
      }
    }
    // The member list with ?channelId=: who can see it (seesChannelSql, unless every member does: seenByWholeServer),
    // asked by one who sees it; a deactivated account isn't listed anywhere (lib/members.ts), nor an Admin looking in,
    // and the age question isn't asked (as channelViewers)
    for (const c of serverChannels) {
      const res = await http(people.principal.cookie, 'GET', `/api/servers/${S}/members?channelId=${c}&limit=500`)
      const got = new Set((res.json?.members ?? []).map((m) => m.id))
      for (const p of memberIds) {
        if (p === people.deact.id) { if (got.has(p)) httpWrong.members.push(`${variant}: deact/${chName[c]}: listed`); continue }
        const me = data.people[p], d = me.channels[c]
        const sees = d.access || d.asAdult === true
        // (K2-3 until 0.10.0 F9a: every member listed for a channel nobody's View is denied in)
        if (got.has(p) !== sees) httpWrong.members.push(`${variant}: ${name[p]}/${chName[c]}: listed ${got.has(p)}, getChannelAccess ${d.access}`)
      }
    }
    const where = { list: 'GET /api/servers/:serverId/channels (visibleChannelsSql)', bits: 'the channel list\'s permissions (channelPermissionsOf)',
      messages: 'GET …/channels/:channelId/messages (getChannelAccess)', search: 'GET /api/servers/:serverId/search (visibleChannelsSql)',
      members: 'GET /api/servers/:serverId/members?channelId= (seesChannelSql)',
      membersAsked: 'GET /api/servers/:serverId/members?channelId= of a channel the asker can\'t open (the made-up channel\'s answer)' }
    for (const [k, list] of Object.entries(httpWrong)) check(`[${variant}] over HTTP, ${where[k]} agrees with getChannelAccess and can()`, [], list.slice(0, 20))
    return data
  }

  // ------------------------------------------------------------ as built
  const plain = await compare('as built', { overHttp: true })
  // The fixture's own shapes, as the walk wrote them down (its cast's expectations)
  const sees = (tag, key) => plain.people[people[tag].id].channels[channels[key].id].access
  check('the cast: #private is seen by the Provost, the listed member, its moderator, Manage channels, an Admin looking in; not by a member',
    [true, true, true, true, true, true, false], ['provost', 'listed', 'chanMod', 'chanMgr', 'admViewer', 'admMod', 'member'].map((t) => sees(t, 'private')))
  check('…the synced child of Staff follows it (the Proctor sees it, a member doesn\'t); the unsynced one is the other way round',
    [true, false, false, true], [sees('proctor', 'synced'), sees('member', 'synced'), sees('proctor', 'unsynced'), sees('member', 'unsynced')])
  check('…a role\'s deny beats another role\'s allow (Head holds both); a person\'s allow beats their role\'s deny', [false, true], [sees('head', 'roleConflict'), sees('proctor', 'userBeatsRole')])
  check('…the 18+ channel: closed to the minor, open to those who have said they\'re 18', [false, true, true], [sees('minor', 'age'), sees('member', 'age'), sees('principal', 'age')])
  check('…no access for the outsider, the banned, an expired look or a look whose holder lost Moderate servers', [false, false, false, false],
    ['outsider', 'banned', 'admExpired', 'admStale'].map((t) => sees(t, 'general')))
  const dmOf = (tag) => plain.people[people[tag].id].channels[cast.dm].access
  check('…the DM is its two people\'s, not the Principal\'s nor an Admin\'s', [true, true, false, false, false], ['member', 'listed', 'principal', 'admViewer', 'admMod'].map(dmOf))
  const wholeOnes = serverChannels.filter((c) => plain.whole[c])
  console.log(`(as built, ${wholeOnes.length} of ${serverChannels.length} channels are seen by every member: ${wholeOnes.map((c) => chName[c]).join(', ')})`)
  check('…on a server whose @everyone holds View, a channel nobody\'s View is denied in is told to the server\'s room alone: one emit (0.10.0 F9a)',
    [true, []], [wholeOnes.length > 0, wholeOnes.filter((c) => JSON.stringify(plain.audience[c]) !== JSON.stringify([`server:${S}`])).map((c) => chName[c])])

  // ------------------------------------------------------------ with each lock, and all four
  const admin = cast.admin
  const LOCKS = {
    files: [{ attachments: false, linkPreviews: true }, BIT.ATTACH_FILES],
    video: [{ cameras: false, memberLimitMax: null }, BIT.VIDEO],
    mentions: [{ everyone: false }, BIT.MENTION_EVERYONE],
    invites: [{ who: 'managers', maxHours: null }, BIT.CREATE_INVITE],
  }
  const lock = (key) => http(admin.cookie, 'PUT', '/api/instance/locks', { serverId: S, key, value: LOCKS[key][0] })
  const unlock = (key) => http(admin.cookie, 'DELETE', `/api/instance/locks/${key}?serverId=${S}`)
  for (const [key, [, withheld]] of Object.entries(LOCKS)) {
    check(`(the ${key} lock on)`, 200, (await lock(key)).status)
    const data = await compare(`${key} lock`, { overHttp: false })
    // What the lock withholds is gone from can() in every channel each person opens, the Principal's included (invites
    // to managers: but from the Principal and whoever holds Manage server or Administrator, who keep Create invites,
    // which nothing else here takes), and so from every copy that carries bits (above)
    const manages = (u) => { const s = data.people[u.id].server; return !!s && !s.adminView && (s.isOwner || (BigInt(s.permissions) & (BIT.MANAGE_SERVER | BIT.ADMINISTRATOR)) !== 0n) }
    const off = []
    for (const [t, u] of Object.entries(people)) {
      for (const c of serverChannels) {
        const d = data.people[u.id].channels[c]
        // (K2-2 until 0.10.0 F9a: a moderator's look held Mention everyone under the Mentions lock)
        if (!d.access || ((BigInt(d.bits) & withheld) !== 0n) === (key === 'invites' && manages(u))) continue
        off.push(`${t}/${chName[c]}`)
      }
    }
    check(`[${key} lock] nobody holds what it withholds in any channel${key === 'invites' ? ', but the Principal and those with Manage server or Administrator, who all still do' : ', the Principal included'}`,
      [], off.slice(0, 20))
    check(`(the ${key} lock off)`, 200, (await unlock(key)).status)
  }
  for (const key of Object.keys(LOCKS)) await lock(key)
  await compare('all four locks', { overHttp: true })
  for (const key of Object.keys(LOCKS)) await unlock(key)

  // ------------------------------------------------------------ @everyone not given View channel
  const everyone = (await http(people.principal.cookie, 'GET', `/api/servers/${S}/roles`)).json.roles.find((r) => r.position === 0)
  const set = (bits) => http(people.principal.cookie, 'PATCH', `/api/servers/${S}/roles/${everyone.id}`, { permissions: String(bits) })
  check('(@everyone without View channel)', 200, (await set(BigInt(everyone.permissions) & ~VIEW)).status)
  const unviewed = await compare('@everyone without View', { overHttp: true })
  check('…#general, with @everyone not given View, is told to its viewers\' own rooms, not the server\'s (0.10.0 F9a, S109)',
    [false, unviewed.viewers[channels.general.id].length], [unviewed.audience[channels.general.id].includes(`server:${S}`), unviewed.audience[channels.general.id].length])
  check('(@everyone given View channel again)', 200, (await set(BigInt(everyone.permissions))).status)

  // ------------------------------------------------------------ @everyone not given Read history (round 1's read)
  // Search asks Read history per channel (0.10.0 F9a; before, server-wide first): whoever lacks it there finds what a
  // channel's override lets them read; the channel list and the messages route ask per channel too
  check('(@everyone without Read history)', 200, (await set(BigInt(everyone.permissions) & ~READ)).status)
  await compare('@everyone without Read history', { overHttp: true })
  check('(@everyone given Read history again)', 200, (await set(BigInt(everyone.permissions))).status)

  for (const [lead, list] of Object.entries(known)) {
    if (list.length) console.log(`TODO  ${lead}: ${KNOWN[lead]}: ${list.length} pair(s), e.g. ${list.slice(0, 6).join('; ')}`)
    else console.log(`NOTE  ${lead} no longer shows (${KNOWN[lead]}): make its pairs a check`)
  }
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  if (cast) await cast.cleanup()
}
console.log(`(${pairCount} person-channel pairs compared, seed ${SEED}, ${Object.values(known).filter((l) => l.length).length} known difference(s) left as TODO, in ${((Date.now() - started) / 1000).toFixed(1)} s)`)
await finish()
